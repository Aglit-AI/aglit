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
import { ChatHistoryService, updateSessionAgentMode } from '../services/chat/chat-history-service';
import {
  ChatOrchestratorService,
  addSubscriber,
  emitEventToSession,
  getActiveProviderInvocations,
  GlobalSessionEventSubscriber,
  killProcessBySessionId,
  removePersistedInvocationsForSession,
  removeSubscriber,
  setActiveSessionsChangeCallback,
  setSessionAutoApproveTools,
  subscribeToGlobalSessionEvents,
  unsubscribeFromGlobalSessionEvents,
  waitForSessionCompletion,
  type ActiveSessionsChangeReason,
} from '../services/chat/chat-orchestrator-service';
import { SessionTodoService } from '../services/chat/session-todo-service';
import { ConversationSearchService } from '../services/chat/conversation-search-service';
import { BrowserService } from '../services/core/browser/browser-automation-service';
import { BugReportService } from '../services/bug/bug-report-service';
import { WindowRecordingService } from '../services/core/window/window-recording-service';
import { DesktopService } from '../services/core/desktop-automation-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { TerminalService } from '../services/core/terminal/terminal-automation-service';
import { LiveStreamControllerService } from '../services/live-stream/live-stream-controller-service';
import { LiveStreamEventStore } from '../services/live-stream/live-stream-event-store';
import { StreamStateRepository } from '../services/live-stream/stream-state-repository';
import { BrowserProfileService } from '../services/profile/browser-profile-service';
import { TerminalProfileService } from '../services/profile/terminal-profile-service';
import { stripPastedTags } from '../utils/text-utils';
import { createProviderRequestHandler } from '../services/provider/provider-request-handler';
import { SystemSettingsService } from '../services/system-settings-service';
import { transcribeAudio } from '../services/whisper-bridge';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { createTypedHandler } from '../utils/typed-handler';
import { createLiveStreamInteractionRouter } from './live-stream-interaction-router';

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

export interface ChatsRouterDependencies {
  // All dependencies are optional - resolved from container if not provided
  sessionHistoryService?: ChatHistoryService;
  conversationSearchService?: ConversationSearchService;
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
  bugReportService?: BugReportService;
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

export function createChatsRouter(deps: ChatsRouterDependencies = {}, config?: BaseRouterConfig) {
  // ===========================================
  // Resolve all dependencies from container (deps allows overrides for testing)
  // ===========================================
  const sessionHistoryService =
    deps.sessionHistoryService || container.resolve<ChatHistoryService>(ChatHistoryService);
  const conversationSearchService =
    deps.conversationSearchService ||
    container.resolve<ConversationSearchService>(ConversationSearchService);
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
  const bugReportService = deps.bugReportService || container.resolve(BugReportService);

  const baseRouter = new BaseRouter({
    ...config,
    prefix: 'chats',
  });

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

  let desktopCapturerService: WindowRecordingService | undefined;
  try {
    desktopCapturerService = container.resolve<WindowRecordingService>('WindowRecordingService');
  } catch (error) {
    try {
      desktopCapturerService = container.resolve(WindowRecordingService);
    } catch {
      desktopCapturerService = undefined;
      console.warn(
        '⚠️ [ChatsRouter] WindowRecordingService not available; desktop window streaming disabled.'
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
  const sessionTodoService = container.resolve(SessionTodoService);
  const systemSettingsService = container.resolve(SystemSettingsService);
  const browserProfileService = container.resolve(BrowserProfileService);
  const terminalProfileService = container.resolve(TerminalProfileService);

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
      sessionTodoService,
      systemSettingsService,
      browserProfileService,
      terminalProfileService,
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
      `📡 [ActiveSessionsStream] Broadcasting to ${activeSessionsStreamSubscribers.size} subscribers`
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
   * GET /chats/:sessionId
   * Get full conversation details for a specific session
   */
  const getSessionConversationHandler = createTypedHandler<'/chats/{sessionId}', 'get'>(
    async (req, res) => {
      try {
        const { sessionId } = req.params;
        const agentId = req.query.agentId;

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
    }
  );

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
  const updateSessionTitleHandler = createTypedHandler<'/chats/{sessionId}/title', 'patch'>(
    async (req, res) => {
      const { sessionId } = req.params;
      const agentId = req.query.agentId || req.body?.agentId;
      const title = req.body?.title;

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
    }
  );

  /**
   * PATCH /chats/:sessionId/agent-mode
   * Update agent mode settings (autoApproveTools) for a specific session
   */
  const updateSessionAgentModeHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const agentId = (req.query.agentId as string) || (req.body?.agentId as string);
    const autoApproveTools = req.body?.autoApproveTools;

    if (!agentId) {
      res.status(400).json({
        success: false,
        error: 'agentId parameter is required',
      });
      return;
    }

    if (typeof autoApproveTools !== 'boolean') {
      res.status(400).json({
        success: false,
        error: 'autoApproveTools must be a boolean',
      });
      return;
    }

    try {
      // Get session path from storage manager
      const sessionPath = storageManager.getFullFilePath(
        ['agents', agentId, 'sessions', sessionId],
        { ensureParent: false }
      );

      await updateSessionAgentMode(sessionPath, { autoApproveTools });

      // Update in-memory cache for active sessions (fast path for tool approval checks)
      setSessionAutoApproveTools(sessionId, autoApproveTools);

      // Emit event to session to notify listeners of the change
      emitEventToSession(sessionId, {
        type: 'agent_mode_changed',
        autoApproveTools,
        timestamp: new Date().toISOString(),
      });

      res.json({
        success: true,
        autoApproveTools,
      });
    } catch (error: any) {
      console.error(
        `❌ [ChatsRouter] Failed to update agent mode for session ${sessionId}:`,
        error
      );
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to update session agent mode',
      });
    }
  };

  /**
   * DELETE /chats/:sessionId
   * Delete a specific session and its resources from disk
   */
  const deleteSessionHandler = createTypedHandler<'/chats/{sessionId}', 'delete'>(
    async (req, res) => {
      const { sessionId } = req.params;
      const agentId = req.query.agentId || (req.body?.agentId as string);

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
    }
  );

  /**
   * DELETE /chats/all
   * Delete all agent session data from filesystem
   */
  const deleteAllSessionsHandler = createTypedHandler<'/chats/all', 'delete'>(async (_req, res) => {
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
  });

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
   * GET /chats
   * Get conversation summaries (lightweight version for sidebar)
   */
  const getConversationSummariesHandler = createTypedHandler<'/chats', 'get'>(async (req, res) => {
    try {
      const query: SessionHistoryQuery = {
        agentId: req.query.agentId as string | undefined,
        limit: req.query.limit ?? 50,
        sortBy: 'lastActivity',
        sortOrder: 'desc',
        includeMessages: false, // Don't include full messages for summaries
        includeToolExecutions: false, // Don't include tool executions for summaries
      };

      const result = await sessionHistoryService.getRecentConversations(query);

      // Get active sessions to determine status (SSOT for hasPendingApproval)
      const activeSessions = getActiveProviderInvocations();
      const activeSessionMap = new Map<
        string,
        { status: 'active' | 'stopped' | 'ended'; hasPendingApproval: boolean }
      >();
      for (const session of activeSessions) {
        if (session.sessionId) {
          activeSessionMap.set(session.sessionId, {
            status: session.status ?? 'active',
            hasPendingApproval: session.hasPendingApproval ?? false,
          });
        }
      }

      // Transform to summaries (lighter weight)
      const summaries = result.conversations.map(conv => {
        const fullConv = conv as any;
        const pausedAction = fullConv?.pausedAction ?? null;
        const sessionContext = fullConv?.sessionContext ?? undefined;
        // hasPendingApproval comes from active sessions (SSOT), not from disk
        const activeEntry = activeSessionMap.get(conv.id);
        const hasPendingApproval = activeEntry?.hasPendingApproval ?? false;

        // Determine status: 'active' if running, 'paused' if pending approval, 'completed' otherwise
        let status: 'active' | 'paused' | 'completed' = 'completed';
        if (activeEntry?.status === 'active') {
          status = hasPendingApproval ? 'paused' : 'active';
        }
        const sanitizedTitle =
          stripPastedTags(conv.title || '').trim() ||
          conv.title ||
          `Session ${conv.id.split('-').pop()}`;

        const summary: ConversationSummary = {
          id: conv.id,
          agentId: conv.agentId,
          agentName: conv.agentName,
          title: sanitizedTitle,
          lastActivity: conv.lastActivity,
          messageCount: 0, // Not included in summary mode
          toolExecutionCount: 0, // Not included in summary mode
          hasErrors: false, // Not included in summary mode
          hasPendingApproval,
          pausedAction,
          preview: undefined, // Not included in summary mode
          status,
          sessionContext,
        };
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
  });

  /**
   * GET /chats/bug-reports
   * Aggregate recent bug reports captured via finalize_message metadata
   */
  const getBugReportsHandler = async (req: Request, res: Response) => {
    try {
      const limitParam = parseInt((req.query.limit as string) ?? '', 10);
      const limit = Number.isFinite(limitParam) ? Math.min(Math.max(limitParam, 1), 250) : 100;
      const sessionLimitParam = parseInt((req.query.sessionLimit as string) ?? '', 10);
      const sessionLimit = Number.isFinite(sessionLimitParam)
        ? Math.min(Math.max(sessionLimitParam, limit), 500)
        : Math.min(Math.max(limit * 3, 60), 500);

      const { items } = await bugReportService.getBugReportFeed({
        limit,
        sessionSampleSize: sessionLimit,
      });

      res.json({
        success: true,
        bugs: items,
      });
    } catch (error) {
      console.error('❌ [ChatsRouter] Failed to load bug reports:', error);
      res.status(500).json({ success: false, error: 'Failed to load bug reports' });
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
  const searchConversationsHandler = createTypedHandler<'/chats/search', 'get'>(
    async (req, res) => {
      try {
        const query = req.query.q;
        const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 20;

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
          results: results.map(r => ({
            ...r,
            id: r.sessionId,
            lastActivity: r.lastActivity.toISOString(),
          })),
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
    }
  );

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
      // Use sessionTodoService to get items from the unified todo-list.json
      // This ensures user-queued messages and agent todos are in the same list
      const items = await sessionTodoService.list(agentId, sessionId);
      const summary = await sessionTodoService.getSummary(agentId, sessionId);
      res.json({ success: true, queued: items, pendingCount: summary.pending, summary });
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
      // Use sessionTodoService to add to the unified todo-list.json
      // This ensures user-queued messages and agent todos are in the same list
      const { item, items } = await sessionTodoService.enqueue(
        agentId,
        sessionId,
        message,
        metadata
      );
      const summary = await sessionTodoService.getSummary(agentId, sessionId);

      emitEventToSession(sessionId, {
        type: 'todos_updated',
        data: {
          pendingCount: summary.pending,
          items,
          summary,
        },
      });

      res.json({ success: true, queued: item, pendingCount: summary.pending, summary });

      // Don't auto-process queued messages on enqueue - this can cause race conditions
      // where messages are processed while a tool approval is pending but not yet registered.
      // Queue processing happens naturally when:
      // 1. A session completes (invocation ends)
      // 2. A tool approval is resolved
      // 3. A session is explicitly resumed
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to enqueue message:', error);
      res
        .status(500)
        .json({ success: false, error: error?.message || 'Failed to enqueue message' });
    }
  };

  /**
   * GET /chats/:sessionId/todos
   * Get session todo list with proof of completion
   */
  const getTodosHandler = createTypedHandler<'/chats/{sessionId}/todos', 'get'>(
    async (req, res) => {
      const { sessionId } = req.params ?? {};
      const agentIdParam = typeof req.query?.agentId === 'string' ? req.query.agentId : undefined;
      const agentId = agentIdParam?.trim();

      if (!sessionId || !agentId) {
        res.status(400).json({ success: false, error: 'sessionId and agentId are required' });
        return;
      }

      try {
        const items = await sessionTodoService.list(agentId, sessionId);
        const summary = await sessionTodoService.getSummary(agentId, sessionId);
        res.json({
          success: true,
          todos: items,
          summary,
        });
      } catch (error: any) {
        console.error('❌ [ChatsRouter] Failed to retrieve todos:', error);
        res.status(500).json({ success: false, error: error?.message || 'Failed to load todos' });
      }
    }
  );

  /**
   * GET /chats/active/stream
   * SSE stream for active session updates
   */
  const activeSessionsStreamHandler = createTypedHandler<'/chats/active/stream', 'get'>(
    async (req, res) => {
      // BaseRouter already applies and flushes SSE headers, so simply start streaming payloads.
      verboseLog('✅ [ActiveSessionsStream] Client connected');

      // Get agent ID from query param for remote chat mode filtering
      const filterAgentId = req.query?.agentId as string | undefined;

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
      // Global session events (tool approvals, stops, etc.) - makes active stream the SSOT
      const globalSub: GlobalSessionEventSubscriber = (sid, aid, evt) => {
        if (filterAgentId && aid !== filterAgentId) return;
        safeWrite(
          `data: ${JSON.stringify({ type: 'session_event', sessionId: sid, agentId: aid, event: evt })}\n\n`
        );
      };
      subscribeToGlobalSessionEvents(globalSub);
      const cleanup = () => {
        activeSessionsStreamSubscribers.delete(subscriber);
        unsubscribeFromGlobalSessionEvents(globalSub);
      };
      // Keep-alive (30s) to prevent Cloudflare 100s timeout
      const keepAlive = setInterval(() => {
        if (res.writableEnded) {
          clearInterval(keepAlive);
          cleanup();
          return;
        }
        if (!safeWrite(': keep-alive\n\n')) {
          clearInterval(keepAlive);
          cleanup();
        }
      }, 30000);
      req.on('close', () => {
        clearInterval(keepAlive);
        cleanup();
      });
    }
  );

  /**
   * GET /chats/:sessionId/events/stream
   * SSE stream for session-specific events
   */
  const sessionEventsStreamHandler = createTypedHandler<'/chats/{sessionId}/events/stream', 'get'>(
    async (req, res) => {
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
        safeWrite(
          `data: ${JSON.stringify({ type: 'error', error: 'Session ID is required' })}\n\n`
        );
        res.end();
        return;
      }

      // Find the active session
      const findActiveSession = () =>
        getActiveProviderInvocations().find(s => s.sessionId === sessionId) ?? null;

      let session = findActiveSession();
      if (!session) {
        const waitForActivation = async (): Promise<typeof session> => {
          const WAIT_TIMEOUT_MS = 5000;
          const POLL_INTERVAL_MS = 200;
          const deadline = Date.now() + WAIT_TIMEOUT_MS;
          while (Date.now() < deadline) {
            const candidate = findActiveSession();
            if (candidate) {
              return candidate;
            }
            await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
          }
          return null;
        };

        session = await waitForActivation();
      }

      if (!session) {
        console.log(`⚠️ [SSE] Session inactive, sending stop: ${sessionId}`);
        safeWrite(
          `data: ${JSON.stringify({
            type: 'session_stop',
            sessionId,
            reason: 'completed',
            message: 'Session has completed',
            timestamp: new Date().toISOString(),
          })}\n\n`
        );
        res.end();
        return;
      }

      // Note: BaseRouter already sets SSE headers for streaming: true endpoints
      const targetStreamId = session.streamId;

      console.log(`✅ [SSE] Connected: ${sessionId}, streamId: ${targetStreamId}`);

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

      console.log(`✅ [SSE] Subscribed: streamId=${targetStreamId}, session=${sessionId}`);

      // Send acknowledgment
      sessionEventSubscriber({ type: 'connected', sessionId, streamId: targetStreamId });

      // Send initial live stream snapshot so UI can hydrate immediately without polling.
      const resolvedAgentId =
        (typeof session.agentId === 'string' && session.agentId.trim().length > 0
          ? session.agentId.trim()
          : resolveAgentIdForSession(sessionId, undefined, storageManager)) || undefined;
      if (resolvedAgentId && liveStreamStateService) {
        try {
          const snapshots = liveStreamStateService.loadStateWithFrames(resolvedAgentId, sessionId);
          if (snapshots && Object.keys(snapshots).length > 0) {
            const ids = Object.values(snapshots).map(
              s => `${s.streamId}(${s.frames?.length ?? 0})`
            );
            console.log(`🖼️ [SSE] live_stream_snapshot ${sessionId}: ${ids.join(', ')}`);
            sessionEventSubscriber({
              type: 'live_stream_snapshot',
              sessionId,
              agentId: resolvedAgentId,
              snapshots,
            });
          }
        } catch (snapshotError) {
          console.warn(
            `⚠️ [SessionEventsStream] Failed to load initial live stream snapshot for ${sessionId}:`,
            snapshotError
          );
        }
      }

      // Keep-alive mechanism to prevent Cloudflare 100-second timeout (30s interval)
      let clientDisconnected = false;
      const keepAliveInterval: ReturnType<typeof setInterval> = setInterval(() => {
        if (res.writableEnded) return clearInterval(keepAliveInterval);
        if (!safeWrite(': keep-alive\n\n')) {
          clearInterval(keepAliveInterval);
          handleDisconnect();
        }
      }, 30000);

      function handleDisconnect() {
        if (clientDisconnected) return;
        clientDisconnected = true;
        clearInterval(keepAliveInterval);
        removeSubscriber(targetStreamId, sessionEventSubscriber);
      }
      req.on('close', handleDisconnect);
      req.on('aborted', handleDisconnect);
      res.on('close', handleDisconnect);
    }
  );

  /**
   * POST /chats/:sessionId/stop
   * Stop a session
   */
  const stopSessionHandler = createTypedHandler<'/chats/{sessionId}/stop', 'post'>(
    async (req, res) => {
      const { sessionId } = req.params;

      const agentIdParam = req.query.agentId?.trim();

      const resolvedAgentId = resolveAgentIdForSession(sessionId, agentIdParam, storageManager);

      // Finalize BEFORE killing to ensure backlog/frames are captured while sessions are still active
      try {
        await liveStreamControllerService.finalizeSessionBeforeCancel({
          sessionId,
          agentId: resolvedAgentId ?? undefined,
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

      try {
        await agentManagementService.rejectPendingApprovalsForSession(
          sessionId,
          'Session stopped before pending tool approvals were resolved.'
        );
      } catch (error) {
        console.warn(
          `⚠️ [ChatsRouter] Failed to reject pending approvals for session ${sessionId}:`,
          error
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

      res.json({ success: true, wasRunning: killed, agentId: resolvedAgentId ?? undefined });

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
    }
  );

  // Mount live-stream interaction routes at /chats/:sessionId/live-streams/*
  // Use getRawRouter() to avoid adding 404 handler before all routes are registered
  // IMPORTANT: The prefix here must match the full IPC path for routes to be found in RouteRegistry
  const liveStreamRouter = createLiveStreamInteractionRouter(
    {
      browserService: browserService!,
      storageManager,
      desktopCapturerService,
      desktopService,
    },
    { prefix: 'chats/:sessionId/live-streams', mergeParams: true }
  );
  baseRouter.getRawRouter().use('/:sessionId/live-streams', liveStreamRouter);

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
    // Active sessions stream (must be before /:sessionId)
    {
      path: '/active/stream',
      method: 'GET',
      handler: activeSessionsStreamHandler,
      streaming: true,
    },
    // Other specific routes (must be before /:sessionId)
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
      path: '/bug-reports',
      method: 'GET',
      handler: getBugReportsHandler,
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
      path: '/:sessionId/todos',
      method: 'GET',
      handler: getTodosHandler,
    },
    {
      path: '/:sessionId/events/stream',
      method: 'GET',
      handler: sessionEventsStreamHandler,
      streaming: true,
    },
    {
      path: '/:sessionId/stop',
      method: 'POST',
      handler: stopSessionHandler,
    },
    {
      path: '/:sessionId/errors',
      method: 'GET',
      handler: getSessionErrorsHandler,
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
      path: '/:sessionId/agent-mode',
      method: 'PATCH',
      handler: updateSessionAgentModeHandler,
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
