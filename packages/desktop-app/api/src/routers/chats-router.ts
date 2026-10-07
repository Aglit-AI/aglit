import { createChatViewedUpdateHandler } from './chat-viewed-update-handler';
import { createApprovalOversightHandlers } from './approval-oversight-handler';
import { requireBiometricToolApproval } from '../services/tool/first-party-providers/system/tools/biometric-approval';
import managedDeviceRegistrations from '../../../../public-api/src/worker/registered-device-catalog.json';
import { resolveEmployeeDeviceInventory } from '../services/devices/registered-device-service';
import { listChatDesktopParticipants } from '../services/devices/chat-desktop-participants';
import { getManagedWorkspaceDeviceAssignments } from '../services/workspace/workspace-service';
import { Request, Response } from 'express';
import * as fs from 'fs';
import { createHash } from 'crypto';
import multer from 'multer';
import * as os from 'os';
import * as path from 'path';
import { resolveToolIcon } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { AgentManagementService } from '../services/agent/agent-management-service';
import { AgentLearningService } from '../services/agent/agent-learning-service';
import { PausedToolService } from '../services/agent/paused-tool-service';
import { ApiKeyService } from '../services/auth/api-key-service';
import {
  ChatOrchestratorService,
  addSubscriber,
  addSessionEventSubscriber,
  coldStopPersistedProviderInvocationsForSession,
  emitEventToSession,
  getActiveProviderInvocations,
  getSessionEventOwnerPorts,
  getSessionEventOwners,
  GlobalSessionEventSubscriber,
  killProcessBySessionId,
  killProviderInvocation,
  wasSessionUserCancelled,
  markSessionAsUserCancelled,
  removePersistedInvocationsForSession,
  removeSessionEventSubscriber,
  removeSubscriber,
  resumePausedSession,
  setActiveSessionsChangeCallback,
  subscribeToGlobalSessionEvents,
  unsubscribeFromGlobalSessionEvents,
  waitForSessionCompletion,
  type ActiveSessionsChangeReason,
} from '../services/chat/chat-orchestrator-service';
import {
  isHttpSessionEventRequest,
  isOwnerSessionEventRelay,
  relaySessionEventsToOwner,
  subscribeToOwnerSessionEvents,
} from './session-events-owner-relay';
import { coldStopResidentProviderProcessesForSession } from '../services/chat/provider-process-tree-service';
import {
  ensureExplicitChatStopCompleted,
  parseExplicitChatStopSource,
} from '../services/chat/chat-stop-request-policy';
import { persistSessionTerminalState } from '../services/chat/session-lifecycle-state-service';
import { updateSessionVoiceMode } from '../services/chat/chat-history-service';
import { PendingUserMessageService } from '../services/chat/pending-user-message-service';
import { SessionTodoService } from '../services/chat/session-todo-service';
import { BrowserService } from '../services/core/browser/browser-automation-service';
import { WindowRecordingService } from '../services/core/window/window-recording-service';
import { DesktopService } from '../services/core/desktop-automation-service';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { TerminalService } from '../services/core/terminal/terminal-automation-service';
import { LiveStreamControllerService } from '../services/live-stream/live-stream-controller-service';
import { LiveStreamEventStore } from '../services/live-stream/live-stream-event-store';
import { StreamStateRepository } from '../services/live-stream/stream-state-repository';
import { BrowserProfileService } from '../services/profile/browser-profile-service';
import { TerminalProfileService } from '../services/profile/terminal-profile-service';
import { createProviderRequestHandler } from '../services/provider/provider-request-handler';
import { SystemSettingsService } from '../services/system-settings-service';
import { ConversationSearchService } from '../services/chat/conversation-search-service';
import { ChatHistoryService } from '../services/chat/chat-history-service';
import { initializeAgentSession } from '../services/chat/session-init-service';
import {
  getAgentSessionPath,
  readSessionAgentIdFromPath,
} from '../services/chat/session-path-resolver';
import { resolveManagedWorkspacePrimaryAgentId } from '../services/workspace/workspace-service';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { readRecentChatAttention } from '../services/remote/chat-attention-events';
import { TaskService } from '../services/task/task-service';
import { DurableTaskRuntimeStore } from '../services/task/durable-task-runtime-store';
import {
  buildActiveSessionStateMap,
  type RecentConversationSummaryPayload,
  serializeRecentConversationSummaries,
} from '../services/chat/recent-conversation-summary';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { createTypedHandler } from '../utils/typed-handler';
import { WarmSessionManager } from '../services/core/warm-session-manager';
import { RemoteCameraService } from '../services/core/camera/remote-camera-service';
import { openChatSessionDeepLink, parseSessionFocusFlag } from '../utils/chat-session-focus';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import {
  applyRemoteSseHeaders,
  wrapRemoteSseWrite,
  writeRemoteSseComment,
  writeRemoteSseData,
} from './remote-access-sse';
import { addRemoteDesktopWebRtcRoutes } from './remote-desktop-webrtc-subrouter';
import { createSessionEventsSseLifecycle } from './session-events-sse-lifecycle';

type DesktopDisplayBounds = { x?: number; y?: number; width: number; height: number };
type DesktopStartInteractiveResult = Awaited<
  ReturnType<DesktopService['startInteractiveCapture']>
> & {
  pending?: boolean;
};

const withDesktopStartTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
  onTimeout?: () => void
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        onTimeout?.();
      } catch {
        // Ignore timeout logging failures.
      }
      resolve(fallback);
    }, timeoutMs);

    promise
      .then(value => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(error => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
  });

const resolveDesktopDisplayBounds = async (
  desktopService: DesktopService,
  displayId: number
): Promise<DesktopDisplayBounds | undefined> => {
  let displays: Awaited<ReturnType<DesktopService['getDisplays']>>;
  try {
    displays = await desktopService.getDisplays();
  } catch (error) {
    console.warn('[DesktopChat] Failed to resolve desktop display bounds:', error);
    return undefined;
  }
  const display = displays.find(
    candidate => Number.parseInt(String(candidate.id), 10) === displayId
  );
  const bounds = display?.bounds;
  if (
    !bounds ||
    typeof bounds.width !== 'number' ||
    typeof bounds.height !== 'number' ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height)
  ) {
    return undefined;
  }
  return {
    ...(typeof bounds.x === 'number' && Number.isFinite(bounds.x) ? { x: bounds.x } : {}),
    ...(typeof bounds.y === 'number' && Number.isFinite(bounds.y) ? { y: bounds.y } : {}),
    width: bounds.width,
    height: bounds.height,
  };
};

const VERBOSE_PROVIDER_LOGS = process.env.AGLIT_VERBOSE_PROVIDER_LOGS === 'true';
const verboseLog: (...args: Parameters<typeof console.log>) => void = VERBOSE_PROVIDER_LOGS
  ? (...args) => console.log(...args)
  : () => {};

const toFiniteNumber = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const toTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const REMOTE_ACCESS_REQUEST_HEADER = 'x-aglit-remote-access-request';

const copyStringHeader = (
  req: Request,
  headers: Record<string, string>,
  sourceName: string,
  targetName = sourceName
) => {
  const value = req.headers[sourceName.toLowerCase()];
  const normalized = Array.isArray(value) ? value[0] : value;
  if (typeof normalized === 'string' && normalized.trim().length > 0) {
    headers[targetName] = normalized;
  }
};

const readRequesterRemoteAuth = (req: Request) => {
  const candidates = [
    req.headers['x-aglit-user-email'],
    req.headers['x-cloudflare-oauth-email'],
    req.headers['cf-access-authenticated-user-email'],
  ];
  for (const candidate of candidates) {
    const value = Array.isArray(candidate) ? candidate[0] : candidate;
    if (typeof value === 'string' && value.trim().length > 0) {
      return { authMode: 'email' as const, userEmail: value.trim().toLowerCase() };
    }
  }
  return undefined;
};

export const buildProviderStreamForwardHeaders = (req: Request): Record<string, string> => {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };

  copyStringHeader(req, headers, 'authorization', 'Authorization');
  copyStringHeader(req, headers, 'x-aglit-authorization', 'x-aglit-authorization');
  copyStringHeader(req, headers, 'x-aglit-user-token', 'x-aglit-user-token');
  copyStringHeader(req, headers, 'x-aglit-model-proxy-token', 'x-aglit-model-proxy-token');
  copyStringHeader(req, headers, 'x-aglit-user-email', 'x-aglit-user-email');
  copyStringHeader(req, headers, 'x-cloudflare-oauth-email', 'x-cloudflare-oauth-email');
  copyStringHeader(
    req,
    headers,
    'cf-access-authenticated-user-email',
    'cf-access-authenticated-user-email'
  );
  copyStringHeader(req, headers, 'x-aglit-remote-session', 'x-aglit-remote-session');
  copyStringHeader(req, headers, 'x-aglit-public-chat-session', 'x-aglit-public-chat-session');
  copyStringHeader(req, headers, 'x-aglit-session-owner', 'x-aglit-session-owner');
  copyStringHeader(req, headers, 'x-aglit-client-instance', 'x-aglit-client-instance');
  copyStringHeader(req, headers, 'x-aglit-device-label', 'x-aglit-device-label');
  copyStringHeader(req, headers, REMOTE_ACCESS_REQUEST_HEADER, REMOTE_ACCESS_REQUEST_HEADER);
  copyStringHeader(req, headers, 'x-aglit-remote-access-source', 'x-aglit-remote-access-source');
  if (!headers[REMOTE_ACCESS_REQUEST_HEADER] && req.originalUrl?.includes('/remote-access/')) {
    headers[REMOTE_ACCESS_REQUEST_HEADER] = '1';
    headers['x-aglit-remote-access-source'] = 'desktop';
  }

  return headers;
};

const extractWorkspaceIdFromRequest = (req: Request): string | null => {
  const queryWorkspaceId = Array.isArray(req.query?.workspaceId)
    ? req.query.workspaceId[0]
    : req.query?.workspaceId;
  const bodyWorkspaceId =
    req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? (req.body as { workspaceId?: unknown }).workspaceId
      : null;

  return toTrimmedString(bodyWorkspaceId) ?? toTrimmedString(queryWorkspaceId);
};

const decryptRemoteAccessBodyIfNeeded = (req: Request, res: Response): boolean => {
  const remoteReq = req as Request & { encryptionKey?: Buffer };
  if (!remoteReq.encryptionKey) {
    return true;
  }

  const remoteSessionService = container.resolve(RemoteSessionService);
  if (!remoteSessionService.isEncryptedEnvelope(req.body)) {
    return true;
  }

  try {
    req.body = remoteSessionService.decryptPayloadWithKey(remoteReq.encryptionKey, req.body);
    return true;
  } catch (error) {
    console.error('❌ [ChatsRouter] Failed to decrypt remote-access request body:', error);
    res.status(400).json({
      success: false,
      error: 'Encrypted payload could not be decrypted.',
    });
    return false;
  }
};

export interface ChatsRouterDependencies {
  // All dependencies are optional - resolved from container if not provided
  agentManagementService?: AgentManagementService;
  sessionOrchestratorService?: ChatOrchestratorService;
  liveStreamStateService?: StreamStateRepository;
  liveStreamControllerService?: LiveStreamControllerService;
  storageManager?: FileStorageManager;
  browserService?: BrowserService;
  desktopService?: DesktopService;
  terminalService?: TerminalService;
  toolsProviderService?: any;
  toolApprovalService?: PausedToolService;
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

const getLocalMainServerUrl = (): string => {
  const port = process.env.SERVER_PORT || process.env.PORT || '49117';
  return `http://127.0.0.1:${port}`;
};

export const resolveWorkspaceChatHistoryUserEmailFilter = (params: {
  workspaceId?: string;
  remoteAuthUserEmail?: string;
}): string | undefined => {
  // The consolidated remote-access boundary has already authenticated the caller and authorized
  // the workspace before this handler runs. Within that scope, chats are shared workspace records,
  // so filtering by the email that created a chat would hide it from other authorized subscribers.
  if (params.workspaceId?.trim()) {
    return undefined;
  }

  const normalizedEmail = params.remoteAuthUserEmail?.trim().toLowerCase();
  return normalizedEmail || undefined;
};

export function createChatsRouter(deps: ChatsRouterDependencies = {}, config?: BaseRouterConfig) {
  // ===========================================
  // Resolve all dependencies from container (deps allows overrides for testing)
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
  const toolApprovalService = deps.toolApprovalService || container.resolve(PausedToolService);
  const remoteCameraService = container.resolve(RemoteCameraService);
  const toolsProviderService =
    deps.toolsProviderService ||
    (() => {
      try {
        return container.resolve('ToolsProviderService');
      } catch {
        return null;
      }
    })();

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
  const warmSessionManager = container.resolve(WarmSessionManager);
  const systemSettingsService = container.resolve(SystemSettingsService);
  const pendingUserMessageService = container.resolve(PendingUserMessageService);
  const agentLearningService = container.resolve(AgentLearningService);
  const taskService = container.resolve(TaskService);

  const resolveInstalledAgentId = async (agentId: string): Promise<string | null> => {
    const trimmedAgentId = agentId.trim();
    if (!trimmedAgentId) {
      return null;
    }

    const directAgent = await agentManagementService.getAgent(trimmedAgentId, {
      skipProviderHydration: true,
    });
    if (directAgent?.id) {
      return directAgent.id;
    }

    const allAgents = await agentManagementService.getAllAgents(true);
    const importMatch = allAgents.find(candidate => {
      const importSourceAgentId =
        typeof (candidate as { importSource?: { agentId?: unknown } }).importSource?.agentId ===
          'string' &&
        (candidate as { importSource?: { agentId?: string } }).importSource!.agentId!.trim()
          .length > 0
          ? (candidate as { importSource?: { agentId?: string } }).importSource!.agentId!.trim()
          : null;
      return importSourceAgentId === trimmedAgentId;
    });

    return importMatch?.id ?? null;
  };

  const isPlaceholderInitAgentId = (agentId: string): boolean => {
    const normalized = agentId.trim().toLowerCase();
    return normalized === 'root-agent' || normalized === 'assistant';
  };

  const resolveInitSessionAgentId = async (
    explicitAgentId: string | null,
    workspaceId: string | null
  ): Promise<string | null> => {
    const trimmedExplicitAgentId = explicitAgentId?.trim() || '';
    const shouldUseWorkspacePrimary =
      Boolean(workspaceId?.trim()) &&
      (!trimmedExplicitAgentId || isPlaceholderInitAgentId(trimmedExplicitAgentId));

    if (trimmedExplicitAgentId && !shouldUseWorkspacePrimary) {
      return (await resolveInstalledAgentId(trimmedExplicitAgentId)) ?? trimmedExplicitAgentId;
    }

    if (!workspaceId?.trim()) {
      return trimmedExplicitAgentId
        ? ((await resolveInstalledAgentId(trimmedExplicitAgentId)) ?? trimmedExplicitAgentId)
        : null;
    }

    const workspacePrimaryAgentId = await resolveManagedWorkspacePrimaryAgentId(
      storageManager,
      workspaceId
    );
    if (!workspacePrimaryAgentId?.trim()) {
      return null;
    }

    return (
      (await resolveInstalledAgentId(workspacePrimaryAgentId)) ?? workspacePrimaryAgentId.trim()
    );
  };
  const chatHistoryService = container.resolve(ChatHistoryService);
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
      pendingUserMessageService,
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
      const scopedAgentId = explicitAgentId.trim();
      if (!storageMgr) {
        return null;
      }
      try {
        const scopedSessionPath = getAgentSessionPath(storageMgr, scopedAgentId, sessionId, {
          ensureParent: false,
        });
        if (!fs.existsSync(scopedSessionPath)) {
          return null;
        }
        return readSessionAgentIdFromPath(scopedSessionPath) === scopedAgentId
          ? scopedAgentId
          : null;
      } catch (error) {
        console.warn(
          `⚠️ [ChatsRouter] Failed to verify scoped session ${sessionId} for agent ${scopedAgentId}:`,
          error
        );
        return null;
      }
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
      const sessionPath = storageMgr.getFullFilePath(['sessions', sessionId], {
        ensureParent: false,
      });
      if (!fs.existsSync(sessionPath)) {
        return null;
      }
      return readSessionAgentIdFromPath(sessionPath);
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
    const staleSubscribers: Array<(sessions: any[], reason: ActiveSessionsChangeReason) => void> =
      [];
    for (const subscriber of activeSessionsStreamSubscribers) {
      try {
        subscriber(sessions, reason);
      } catch (error) {
        console.warn('⚠️ [ActiveSessionsStream] Failed to send to subscriber:', error);
        staleSubscribers.push(subscriber);
      }
    }
    for (const staleSubscriber of staleSubscribers) {
      activeSessionsStreamSubscribers.delete(staleSubscriber);
    }
  };

  // Set up callback to broadcast when active sessions change
  setActiveSessionsChangeCallback(broadcastActiveSessions);

  // ===========================================
  // Handler Definitions
  // ===========================================

  /**
   * GET /chats/active
   * SSE stream for active session updates
   */
  const activeSessionsStreamHandler = createTypedHandler<'/chats/active', 'get'>(
    async (req, res) => {
      // BaseRouter already applies and flushes SSE headers, so simply start streaming payloads.
      verboseLog('✅ [ActiveSessionsStream] Client connected');
      const remoteReq = req as RemoteAccessRequest;

      applyRemoteSseHeaders(remoteReq, res);

      const canDeliverSession = (
        sessionId: string | undefined,
        agentId: string | undefined
      ): boolean => {
        if (!sessionId) return false;
        const scope = remoteReq.authorizedSessionEventScope;
        if (!scope) return !remoteReq.remoteUser && !remoteReq.remoteSession;
        return (
          !!agentId && !!scope.canAccessAttention?.({ agentId, sessionId, recipientEmails: [] })
        );
      };

      // Send initial list of active sessions. Do not filter by agent ID here:
      // remote scoped chats can involve legacy, scoped, and primary assistant
      // agent IDs while still referring to the same live session surface.
      const initialSessions = getActiveProviderInvocations().filter(session =>
        canDeliverSession(session.sessionId, session.agentId)
      );
      writeRemoteSseData(remoteReq, res, { type: 'sessions', sessions: initialSessions });

      let cleanedUp = false;
      let subscriber: ((sessions: any[], changeReason: ActiveSessionsChangeReason) => void) | null =
        null;
      let globalSub: GlobalSessionEventSubscriber | null = null;
      const ownerSubscriptions = new Map<
        number,
        {
          close: () => void;
          sessions: Map<string, string>;
        }
      >();
      let synchronizeOwners = async () => {};
      let synchronizingOwners = false;
      const deliveredEvents = new Set<string>();
      const cleanup = () => {
        if (cleanedUp) {
          return;
        }
        cleanedUp = true;
        if (subscriber) {
          activeSessionsStreamSubscribers.delete(subscriber);
        }
        if (globalSub) {
          unsubscribeFromGlobalSessionEvents(globalSub);
        }
        for (const subscription of ownerSubscriptions.values()) subscription.close();
        ownerSubscriptions.clear();
        deliveredEvents.clear();
      };

      // Create subscriber for updates.
      subscriber = (sessions: any[], changeReason: ActiveSessionsChangeReason) => {
        if (res.writableEnded) {
          cleanup();
          return;
        }
        void synchronizeOwners();
        if (
          !writeRemoteSseData(remoteReq, res, {
            type: 'sessions',
            sessions: sessions.filter(session =>
              canDeliverSession(session.sessionId, session.agentId)
            ),
          })
        ) {
          cleanup();
          return;
        }
        if (changeReason !== 'session-refresh') {
          if (
            !writeRemoteSseData(remoteReq, res, {
              type: 'history_refresh',
              reason: changeReason,
            })
          ) {
            cleanup();
          }
        }
      };

      activeSessionsStreamSubscribers.add(subscriber);
      // Global session events (tool approvals, stops, etc.) - makes active stream the SSOT
      globalSub = (sid, aid, evt) => {
        if (cleanedUp) return;
        if (!canDeliverSession(sid, aid)) return;
        if (evt.type === 'task_chat_ready' || evt.type === 'chat_attention') {
          const data = evt.data as Record<string, unknown> | undefined;
          const scope = remoteReq.authorizedSessionEventScope;
          // Both live and replayed attention inherit only the consolidated middleware's
          // authenticated scope. Routing inputs and frontend filtering are not authorization.
          if (
            !scope ||
            !data ||
            !aid ||
            data.agentId !== aid ||
            data.sessionId !== sid ||
            data.deviceId !== scope.deviceId ||
            typeof data.workspaceId !== 'string' ||
            !scope.workspaceIds.has(data.workspaceId)
          )
            return;
          if (evt.type === 'chat_attention') {
            const audience = evt.__attentionAudience as { recipientEmails?: unknown } | undefined;
            if (
              !Array.isArray(audience?.recipientEmails) ||
              !audience.recipientEmails.every((email: unknown) => typeof email === 'string') ||
              !scope.canAccessAttention?.({
                agentId: aid,
                sessionId: sid,
                recipientEmails: audience.recipientEmails,
              })
            )
              return;
          }
        }
        // Dedupe only events with a producer timestamp. Identical unsequenced text
        // fragments can be legitimate consecutive deltas and must remain intact.
        const timing = evt.__serverTiming as { emittedAt?: unknown } | undefined;
        const data = evt.data as { timestamp?: unknown } | undefined;
        if (timing?.emittedAt || evt.timestamp || data?.timestamp) {
          const signature = createHash('sha256')
            .update(JSON.stringify([sid, aid, evt]))
            .digest('hex');
          if (deliveredEvents.has(signature)) return;
          deliveredEvents.add(signature);
          if (deliveredEvents.size > 512)
            deliveredEvents.delete(deliveredEvents.values().next().value!);
        }
        // Audience constraints are server-only authorization context, not UI metadata.
        const { __attentionAudience: _attentionAudience, ...clientEvent } = evt;
        if (
          !writeRemoteSseData(remoteReq, res, {
            type: 'session_event',
            sessionId: sid,
            agentId: aid,
            event: isOwnerSessionEventRelay(req) ? evt : clientEvent,
          })
        ) {
          cleanup();
        }
      };
      subscribeToGlobalSessionEvents(globalSub);
      synchronizeOwners = async () => {
        if (
          cleanedUp ||
          synchronizingOwners ||
          !isHttpSessionEventRequest(req) ||
          isOwnerSessionEventRelay(req)
        )
          return;
        synchronizingOwners = true;
        try {
          const owners = await getSessionEventOwners();
          if (cleanedUp) return;
          for (const owner of owners) {
            let subscription = ownerSubscriptions.get(owner.pid);
            if (!subscription) {
              const sessions = new Map(
                owner.sessions.map(session => [session.sessionId, session.agentId])
              );
              const port =
                req.socket.localPort === Number(process.env.SERVER_PORT)
                  ? owner.mainPort
                  : owner.remotePort;
              const close = subscribeToOwnerSessionEvents(req, res, port, payload => {
                const decoded = remoteReq.encryptionKey
                  ? container
                      .resolve(RemoteSessionService)
                      .decryptPayloadWithKey(
                        remoteReq.encryptionKey,
                        payload as Parameters<RemoteSessionService['decryptPayloadWithKey']>[1]
                      )
                  : payload;
                if (!decoded || typeof decoded !== 'object') return;
                const envelope = decoded as Record<string, unknown>;
                if (envelope.type !== 'session_event' || typeof envelope.sessionId !== 'string')
                  return;
                const agentId = sessions.get(envelope.sessionId);
                if (!agentId || (envelope.agentId !== undefined && envelope.agentId !== agentId))
                  return;
                if (
                  !envelope.event ||
                  typeof envelope.event !== 'object' ||
                  Array.isArray(envelope.event)
                )
                  return;
                globalSub?.(envelope.sessionId, agentId, envelope.event as Record<string, unknown>);
              });
              subscription = { close, sessions };
              ownerSubscriptions.set(owner.pid, subscription);
            }
            // Retain known scopes through finalization: durable owner removal can
            // race the final SSE frame. Only an authenticated owner stream supplies it.
            for (const session of owner.sessions)
              subscription.sessions.set(session.sessionId, session.agentId);
          }
        } catch (error) {
          console.warn('[ActiveSessionsStream] Retained owner discovery failed:', error);
          cleanup();
          res.end();
        } finally {
          synchronizingOwners = false;
        }
      };
      void synchronizeOwners();
      // Keep-alive (30s) to prevent Cloudflare 100s timeout
      const keepAlive = setInterval(() => {
        if (res.writableEnded) {
          clearInterval(keepAlive);
          cleanup();
          return;
        }
        if (!writeRemoteSseComment(remoteReq, res)) {
          clearInterval(keepAlive);
          cleanup();
        }
      }, 30000);
      req.on('close', () => {
        clearInterval(keepAlive);
        cleanup();
      });
      res.once?.('close', () => {
        clearInterval(keepAlive);
        cleanup();
      });

      // Subscribe before reading durable events: a launch racing the snapshot is delivered
      // live, replayed, or both with the same identity/timestamp. Never manufacture attention
      // from a session title or run state, including sessions completed during a disconnect.
      if (remoteReq.authorizedSessionEventScope) {
        const since = Date.now() - 10 * 60 * 1000;
        const runtime = container.resolve(DurableTaskRuntimeStore);
        try {
          for (const { data, recipientEmails } of await readRecentChatAttention(since)) {
            if (cleanedUp) break;
            globalSub(data.sessionId, data.agentId, {
              type: 'chat_attention',
              sessionId: data.sessionId,
              data,
              timestamp: data.createdAt,
              __attentionAudience: { recipientEmails },
            });
          }
          let afterSequence = 0;
          while (!cleanedUp) {
            const events = await runtime.listRecentEvents({
              type: 'task_chat_ready',
              since,
              afterSequence,
            });
            if (events.length === 0) break;
            for (const event of events) {
              if (cleanedUp) break;
              afterSequence = event.sequence;
              const data = event.payload;
              if (!data || typeof data.sessionId !== 'string' || typeof data.agentId !== 'string')
                continue;
              globalSub(data.sessionId, data.agentId, {
                type: 'task_chat_ready',
                sessionId: data.sessionId,
                data,
                timestamp: data.createdAt,
              });
            }
          }
        } catch (error) {
          console.warn('[ActiveSessionsStream] Durable attention replay failed:', error);
          // Force the normal reconnect path to retry replay instead of silently losing it.
          cleanup();
          clearInterval(keepAlive);
          res.end();
        }
      }
    }
  );

  /**
   * GET /chats/:sessionId/events/stream
   * SSE stream for session-specific events
   */
  const sessionEventsStreamHandler = createTypedHandler<'/chats/{sessionId}/events/stream', 'get'>(
    async (req, res) => {
      const { sessionId } = req.params;
      const explicitAgentId =
        typeof req.query.agentId === 'string' ? req.query.agentId.trim() : undefined;
      const remoteReq = req as RemoteAccessRequest;

      // Consolidated route authentication/scoping has already run. The provider may
      // still belong to a draining Electron process whose subscriptions are local.
      // Only this read stream follows that verified owner; new work stays active.
      if (sessionId && explicitAgentId && isHttpSessionEventRequest(req)) {
        const owner = await getSessionEventOwnerPorts(explicitAgentId, sessionId);
        if (owner) {
          const port =
            req.socket.localPort === Number(process.env.SERVER_PORT)
              ? owner.mainPort
              : owner.remotePort;
          relaySessionEventsToOwner(req, res, port);
          return;
        }
      }
      applyRemoteSseHeaders(remoteReq, res);

      if (!sessionId) {
        // SSE headers are already set by BaseRouter, so use SSE format for errors
        writeRemoteSseData(remoteReq, res, { type: 'error', error: 'Session ID is required' });
        res.end();
        return;
      }
      if (!explicitAgentId) {
        writeRemoteSseData(remoteReq, res, {
          type: 'error',
          error: 'Agent ID is required',
        });
        res.end();
        return;
      }

      // Flush response headers before waiting for a provider invocation. Upstream proxies apply
      // a shorter header timeout than the activation grace period, so an idle session would
      // otherwise be aborted before this handler can emit its first connected event.
      writeRemoteSseComment(remoteReq, res, 'connected');

      // Find the active session
      const findActiveSession = () =>
        getActiveProviderInvocations().find(
          s => s.sessionId === sessionId && (!explicitAgentId || s.agentId === explicitAgentId)
        ) ?? null;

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

      const MAX_CONSECUTIVE_FAILURES = 3;
      let currentStreamId: string | null = session?.streamId ?? null;
      let globalEventHandler: GlobalSessionEventSubscriber | null = null;
      let unsubscribeIdleSnapshots: (() => void) | null = null;
      let sessionEventSubscribed = false;
      let keepAliveInterval: ReturnType<typeof setInterval> | null = null;

      const isClientConnectionClosed = (): boolean =>
        res.writableEnded ||
        res.destroyed ||
        Boolean((req as { destroyed?: boolean }).destroyed) ||
        Boolean((req as { socket?: { destroyed?: boolean } }).socket?.destroyed);

      const sessionEventSubscriber = (event: Record<string, unknown>) => {
        sseLifecycle.writeEvent(event);
      };

      const sseLifecycle = createSessionEventsSseLifecycle<Record<string, unknown>>({
        isConnectionClosed: isClientConnectionClosed,
        writeEvent: event => writeRemoteSseData(remoteReq, res, event),
        writeComment: () => writeRemoteSseComment(remoteReq, res),
        cleanup: () => {
          if (keepAliveInterval) {
            clearInterval(keepAliveInterval);
            keepAliveInterval = null;
          }
          if (unsubscribeIdleSnapshots) {
            unsubscribeIdleSnapshots();
            unsubscribeIdleSnapshots = null;
          }
          if (currentStreamId) {
            removeSubscriber(currentStreamId, sessionEventSubscriber);
          }
          if (sessionEventSubscribed) {
            removeSessionEventSubscriber(sessionId, sessionEventSubscriber);
            sessionEventSubscribed = false;
          }
          if (globalEventHandler) {
            unsubscribeFromGlobalSessionEvents(globalEventHandler);
            globalEventHandler = null;
          }
        },
        closeResponse: () => {
          if (res.writableEnded || res.destroyed) return;
          try {
            res.end();
          } catch {
            res.destroy();
          }
        },
        onWriteFailure: (error, consecutiveWriteFailures, maxFailures) => {
          console.error(
            `❌ [SessionEventsStream] Write failed (${consecutiveWriteFailures}/${maxFailures}) for session ${sessionId}:`,
            error
          );
        },
        onFailureLimit: () => {
          console.error(
            `❌ [SessionEventsStream] Too many write failures, disconnecting session ${sessionId}`
          );
        },
        maxConsecutiveFailures: MAX_CONSECUTIVE_FAILURES,
      });

      // Always keep a session-level subscriber registered for the lifetime of the
      // SSE connection. Provider stream subscriptions are an optimization for active
      // sessions, but approval/tool completion events may be emitted after a session
      // has transitioned back to idle. If we only subscribe at the provider-stream
      // layer, remote/web clients can miss those events during active -> idle handoff.
      sessionEventSubscribed = addSessionEventSubscriber(sessionId, sessionEventSubscriber);

      function handleDisconnect() {
        sseLifecycle.disconnect();
      }

      // If no active invocation, check if the session exists on disk (idle session)
      if (!session) {
        const agentIdForSession = resolveAgentIdForSession(
          sessionId,
          explicitAgentId,
          storageManager
        );

        if (!agentIdForSession) {
          // Session doesn't exist at all - send stop
          console.log(`⚠️ [SSE] Session not found, sending stop: ${sessionId}`);
          writeRemoteSseData(remoteReq, res, {
            type: 'session_stop',
            sessionId,
            reason: 'completed',
            message: 'Session not found',
            timestamp: new Date().toISOString(),
          });
          res.end();
          return;
        }

        // Session exists on disk but is idle (no active invocation)
        // Keep SSE connection open and listen for when it becomes active
        console.log(`⏸️ [SSE] Session ${sessionId} is idle, waiting for activity...`);

        // Send connected event for idle session
        sessionEventSubscriber({
          type: 'connected',
          sessionId,
          status: 'idle',
          message: 'Session is idle, waiting for activity',
        });

        // Replay pending remote camera requests for idle sessions too.
        // This recovers camera prompts when a one-shot request was missed and the
        // provider invocation is no longer active.
        try {
          const pendingRemoteCameraStreams = remoteCameraService
            .listStreams()
            .filter(stream => stream.sessionId === sessionId && stream.status === 'pending');
          for (const stream of pendingRemoteCameraStreams) {
            console.log(
              `[SSE] Replaying remote_camera_request for idle session ${sessionId}: ${stream.streamId}`
            );
            sessionEventSubscriber({
              type: 'remote_camera_request',
              sessionId,
              data: {
                streamId: stream.streamId,
                fps: stream.fps,
                width: stream.width,
                height: stream.height,
                label: stream.label,
                facingMode: stream.facingMode,
              },
            });
          }
        } catch (cameraReplayError) {
          console.warn(
            `[SessionEventsStream] Failed to replay idle pending remote camera requests for ${sessionId}:`,
            cameraReplayError
          );
        }

        // Subscribe to global events to forward events for this session
        // and to detect when it becomes active
        globalEventHandler = (
          eventSessionId: string,
          _agentId: string | undefined,
          event: Record<string, unknown>
        ) => {
          if (eventSessionId !== sessionId || isClientConnectionClosed()) return;

          // Forward the event to the client
          sessionEventSubscriber(event);

          // If this session becomes active, try to subscribe to its stream
          if (!currentStreamId) {
            const activeSession = findActiveSession();
            if (activeSession) {
              currentStreamId = activeSession.streamId;
              const subscribed = addSubscriber(currentStreamId, sessionEventSubscriber);
              if (subscribed) {
                console.log(
                  `✅ [SSE] Session ${sessionId} became active, subscribed to stream: ${currentStreamId}`
                );
              }
            }
          }
        };

        subscribeToGlobalSessionEvents(globalEventHandler);

        if (liveStreamStateService) {
          const lastSnapshotSignatureByStream = new Map<string, string>();
          const forwardChangedSnapshots = (snapshots: Record<string, any>) => {
            if (res.writableEnded) return;
            try {
              if (!snapshots || Object.keys(snapshots).length === 0) {
                return;
              }
              let changed = false;
              for (const snapshot of Object.values(snapshots)) {
                const frames = Array.isArray(snapshot?.frames) ? snapshot.frames : [];
                const latestFrame = frames.length > 0 ? frames[frames.length - 1] : null;
                const signature = `${frames.length}:${latestFrame?.path ?? ''}:${latestFrame?.timestamp ?? ''}`;
                const prev = lastSnapshotSignatureByStream.get(snapshot.streamId);
                if (prev !== signature) {
                  lastSnapshotSignatureByStream.set(snapshot.streamId, signature);
                  changed = true;
                }
              }
              if (changed) {
                sessionEventSubscriber({
                  type: 'live_stream_snapshot',
                  sessionId,
                  agentId: agentIdForSession,
                  snapshots,
                });
              }
            } catch (snapshotError) {
              console.warn(
                `[SessionEventsStream] Idle snapshot delivery failed for ${sessionId}:`,
                snapshotError
              );
            }
          };
          forwardChangedSnapshots(
            await liveStreamStateService.loadStateWithFramesAsync(agentIdForSession, sessionId)
          );
          unsubscribeIdleSnapshots = liveStreamStateService.subscribe(
            agentIdForSession,
            sessionId,
            forwardChangedSnapshots
          );
        }
      } else {
        // Active session found - subscribe to its stream
        currentStreamId = session.streamId;

        console.log(`✅ [SSE] Connected: ${sessionId}, streamId: ${currentStreamId}`);

        const subscribed = addSubscriber(currentStreamId, sessionEventSubscriber);
        if (!subscribed) {
          verboseLog(`⚠️ [SessionEventsStream] Failed to subscribe to stream: ${currentStreamId}`);
          writeRemoteSseData(remoteReq, res, {
            type: 'error',
            error: 'Failed to subscribe to session events',
          });
          res.end();
          return;
        }

        console.log(`✅ [SSE] Subscribed: streamId=${currentStreamId}, session=${sessionId}`);

        // Send acknowledgment
        sessionEventSubscriber({ type: 'connected', sessionId, streamId: currentStreamId });

        // Send initial live stream snapshot so UI can hydrate immediately without polling.
        const resolvedAgentId =
          (typeof session.agentId === 'string' && session.agentId.trim().length > 0
            ? session.agentId.trim()
            : resolveAgentIdForSession(sessionId, undefined, storageManager)) || undefined;
        if (resolvedAgentId && liveStreamStateService) {
          try {
            const snapshots = await liveStreamStateService.loadStateWithFramesAsync(
              resolvedAgentId,
              sessionId
            );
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

        // Replay pending remote camera requests so clients can recover after SSE reconnects.
        // Without this replay, dropped one-shot events leave streams stuck in "pending".
        try {
          const pendingRemoteCameraStreams = remoteCameraService
            .listStreams()
            .filter(stream => stream.sessionId === sessionId && stream.status === 'pending');
          for (const stream of pendingRemoteCameraStreams) {
            console.log(
              `[SSE] Replaying remote_camera_request for ${sessionId}: ${stream.streamId}`
            );
            sessionEventSubscriber({
              type: 'remote_camera_request',
              sessionId,
              data: {
                streamId: stream.streamId,
                fps: stream.fps,
                width: stream.width,
                height: stream.height,
                label: stream.label,
                facingMode: stream.facingMode,
              },
            });
          }
        } catch (cameraReplayError) {
          console.warn(
            `[SessionEventsStream] Failed to replay pending remote camera requests for ${sessionId}:`,
            cameraReplayError
          );
        }
        // Also subscribe to global events to catch session_stop events
        globalEventHandler = (
          eventSessionId: string,
          _agentId: string | undefined,
          event: Record<string, unknown>
        ) => {
          if (eventSessionId !== sessionId || isClientConnectionClosed()) return;

          const activeSession = findActiveSession();
          if (!activeSession) {
            currentStreamId = null;
            sessionEventSubscriber(event);
            return;
          }

          // Session still active; keep following the active stream id if it rotated.
          if (currentStreamId !== activeSession.streamId) {
            if (currentStreamId) {
              removeSubscriber(currentStreamId, sessionEventSubscriber);
            }
            currentStreamId = activeSession.streamId;
            addSubscriber(currentStreamId, sessionEventSubscriber);
          }

          // When active, only forward lifecycle events from the global bus.
          // Stream payloads arrive through the stream subscription above.
          if (event.type === 'session_stop' || event.type === 'session_finalized') {
            sessionEventSubscriber(event);
          }
        };
        subscribeToGlobalSessionEvents(globalEventHandler);
      }

      // Keep-alive mechanism to prevent Cloudflare 100-second timeout (30s interval)
      keepAliveInterval = setInterval(() => {
        sseLifecycle.writeKeepAlive();
      }, 30000);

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
      const explicitUserActionSource = parseExplicitChatStopSource(
        (req.body as { source?: unknown } | undefined)?.source
      );
      if (!explicitUserActionSource) {
        res.status(400).json({
          success: false,
          error: 'An explicit stop_button or voice_stop source is required.',
        });
        return;
      }

      const agentIdParam = req.query.agentId?.trim();

      const resolvedAgentId = resolveAgentIdForSession(sessionId, agentIdParam, storageManager);

      const stoppedInvocationIds = new Set(
        getActiveProviderInvocations(true)
          .filter(entry => entry.sessionId === sessionId)
          .map(entry => entry.streamId)
      );
      const isCurrentStop = () =>
        wasSessionUserCancelled(sessionId) &&
        getActiveProviderInvocations(true)
          .filter(entry => entry.sessionId === sessionId)
          .every(entry => stoppedInvocationIds.has(entry.streamId));

      markSessionAsUserCancelled(sessionId);
      await persistSessionTerminalState(sessionId, 'stopped', {
        agentId: resolvedAgentId,
        stopAudit: {
          routeToolOrigin: 'chat_stop_route',
          requestedTarget: {
            sessionId,
            agentId: resolvedAgentId ?? null,
          },
          explicitUserActionSource,
        },
      });
      // Persist the task pause independently of in-memory provider ownership. Recovered
      // providers may be stopped below without killProcessBySessionId finding an entry.
      await taskService.applyChatSessionTaskLifecycleEvent(
        sessionId,
        'session_stopped',
        'Session stopped by user before completion.'
      );
      const cancelledTools = agentManagementService.cancelActiveToolExecutions(
        sessionId,
        'Tool execution cancelled due to session stop'
      );
      if (cancelledTools > 0) {
        console.log(
          `🛑 [ChatsRouter] Cancelled ${cancelledTools} active tool execution(s) for session ${sessionId}`
        );
      }

      // Cancel any pending message waiters (continuous sessions waiting for follow-up)
      pendingUserMessageService.cancelWaiters(sessionId);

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

      // Cancel tool work first so Codex can persist the cancellation output before
      // termination. A stop still prevents new work immediately via the terminal state.
      const activeProvider = getActiveProviderInvocations(true).find(
        entry => entry.sessionId === sessionId
      );
      if (
        resolvedAgentId &&
        (activeProvider?.provider === 'codex' || activeProvider?.provider === 'aglit')
      ) {
        const { waitForCodexToolBoundary } =
          await import('../services/provider/codex-tool-boundary');
        await waitForCodexToolBoundary(
          storageManager.getFullFilePath(['agents', resolvedAgentId, 'sessions', sessionId]),
          2000
        );
      }
      // A concurrent new user message can supersede Stop even before its HTTP response.
      if (!isCurrentStop()) {
        res.json({ success: true, wasRunning: false, agentId: resolvedAgentId ?? undefined });
        return;
      }
      const coldStoppedProviders = coldStopPersistedProviderInvocationsForSession(sessionId);
      const coldStoppedResidentTrees = await coldStopResidentProviderProcessesForSession(sessionId);
      const killed = killProcessBySessionId(sessionId, 'SIGTERM');

      const waitForExitPromise = (async () => {
        try {
          const completion = await ensureExplicitChatStopCompleted({
            waitForCompletion: timeoutMs => waitForSessionCompletion(sessionId, timeoutMs),
            isStillCurrent: isCurrentStop,
            forceStop: () => {
              // Never target the session broadly after acknowledging Stop: a new user turn
              // may already own it. Only terminate invocations captured by this stop request.
              for (const streamId of stoppedInvocationIds)
                killProviderInvocation(streamId, 'SIGKILL');
            },
          });
          if (completion.forced) {
            console.warn(
              `⚠️ [ChatsRouter] Session ${sessionId} still active after SIGTERM; forcing termination for explicit user stop`
            );
          }
          if (!completion.finished) {
            console.error(
              `❌ [ChatsRouter] Session ${sessionId} remained active after forced termination`
            );
          }
        } catch (waitError) {
          console.warn(
            `⚠️ [ChatsRouter] Failed while waiting for session ${sessionId} to exit:`,
            waitError
          );
        }
      })();

      res.json({
        success: true,
        wasRunning: killed || coldStoppedProviders > 0 || coldStoppedResidentTrees > 0,
        agentId: resolvedAgentId ?? undefined,
      });

      setImmediate(async () => {
        await waitForExitPromise;
        if (!isCurrentStop()) return;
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
          console.log(`✅ [ChatsRouter] Session ${sessionId} stopped`);
        } catch (cleanupError) {
          console.warn(
            `⚠️ [ChatsRouter] Failed to remove invocation state for ${sessionId}:`,
            cleanupError
          );
        }
      });
    }
  );

  // Live-stream interaction routes removed - functionality now uses tools API directly
  // See useVisualStreamInteraction.ts which calls p1_desktop_input tool

  // Voice operations moved to /voice/* endpoints in runtime-api.openapi.yaml

  // Update voice mode for a session
  const updateVoiceModeHandler = async (req: Request, res: Response) => {
    const sessionId = toTrimmedString(req.params.sessionId);
    const explicitAgentId =
      toTrimmedString(req.body?.agentId) ??
      toTrimmedString(req.params.agentId) ??
      toTrimmedString(req.query?.agentId);
    const agentId =
      explicitAgentId ??
      (sessionId ? resolveAgentIdForSession(sessionId, undefined, storageManager) : null);
    const { voiceMode } = req.body ?? {};

    if (!agentId || !sessionId) {
      return res.status(400).json({ error: 'Missing agentId or sessionId' });
    }

    if (typeof voiceMode !== 'boolean') {
      return res.status(400).json({ error: 'voiceMode must be a boolean' });
    }

    try {
      const sessionPath = storageManager.getFullFilePath([
        'agents',
        agentId,
        'sessions',
        sessionId,
      ]);
      await updateSessionVoiceMode(sessionPath, voiceMode);
      res.json({ success: true, voiceMode });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to update voice mode:', error);
      res.status(500).json({ error: error.message || 'Failed to update voice mode' });
    }
  };

  // Handler for queuing a pending user message
  // The message will be injected into the next tool call response as x_aglit_user_msg
  const queuePendingUserMessageHandler = async (req: Request, res: Response) => {
    if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
      return;
    }
    const remoteReq = req as RemoteAccessRequest;
    const { sessionId } = req.params;
    const { message } = req.body ?? {};

    if (!sessionId) {
      return res.status(400).json({ error: 'Missing sessionId' });
    }

    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'Missing or empty message' });
    }

    try {
      const trimmedMessage = message.trim();
      pendingUserMessageService.queue(sessionId, trimmedMessage);

      const bodyAgentId =
        req.body && typeof req.body.agentId === 'string' && req.body.agentId.trim().length > 0
          ? req.body.agentId.trim()
          : undefined;
      const queryAgentId =
        typeof req.query.agentId === 'string' && req.query.agentId.trim().length > 0
          ? req.query.agentId.trim()
          : undefined;
      const resolvedAgentId = resolveAgentIdForSession(
        sessionId,
        bodyAgentId ?? queryAgentId ?? remoteReq.agentId,
        storageManager
      );

      if (resolvedAgentId) {
        const timestamp = new Date();
        try {
          await chatHistoryService.logUserMessage(sessionId, resolvedAgentId, {
            content: trimmedMessage,
            timestamp,
            metadata: {
              source: 'queued_user_message',
              sourceDetail: 'pending-message-endpoint',
            },
          });
          emitEventToSession(sessionId, {
            type: 'message_added',
            message: {
              role: 'user',
              content: trimmedMessage,
              timestamp: timestamp.toISOString(),
              metadata: {
                source: 'queued_user_message',
                sourceDetail: 'pending-message-endpoint',
              },
            },
          });
        } catch (logError) {
          console.warn('⚠️ [ChatsRouter] Failed to log queued pending message:', logError);
        }
      }

      const resumeResult = resumePausedSession(sessionId);
      res.json({
        success: true,
        sessionId,
        queued: true,
        resumed: resumeResult.resumed,
      });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to queue pending user message:', error);
      res.status(500).json({ error: error.message || 'Failed to queue message' });
    }
  };

  const providerStreamAliasHandler = async (req: Request, res: Response) => {
    const remoteReq = req as RemoteAccessRequest;
    if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
      return;
    }

    const agentIdQuery = req.query?.agentId;
    const queryAgentId = Array.isArray(agentIdQuery) ? agentIdQuery[0] : agentIdQuery;
    const bodyAgentId =
      req.body && typeof req.body.agentId === 'string' && req.body.agentId.trim().length > 0
        ? req.body.agentId
        : null;
    const middlewareAgentId =
      typeof remoteReq.agentId === 'string' && remoteReq.agentId.trim().length > 0
        ? remoteReq.agentId
        : null;
    const agentId = bodyAgentId ?? middlewareAgentId ?? queryAgentId;
    if (!agentId || typeof agentId !== 'string' || !agentId.trim()) {
      res.status(400).json({ error: 'agentId is required' });
      return;
    }
    const normalizedAgentId = agentId.trim();
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
      req.body.agentId = normalizedAgentId;
    }

    const acceptHeaderRaw = req.headers.accept;
    const acceptHeader = typeof acceptHeaderRaw === 'string' ? acceptHeaderRaw : '';
    const wantsSse = acceptHeader.toLowerCase().includes('text/event-stream');
    const sessionIdFromBody =
      req.body && typeof req.body.sessionId === 'string' && req.body.sessionId.trim().length > 0
        ? req.body.sessionId.trim()
        : null;

    if (!wantsSse && sessionIdFromBody) {
      const targetUrl = `${getLocalMainServerUrl()}/chats/${encodeURIComponent(
        normalizedAgentId
      )}/stream`;

      void (async () => {
        try {
          const response = await fetch(targetUrl, {
            method: 'POST',
            headers: buildProviderStreamForwardHeaders(req),
            body: JSON.stringify(req.body ?? {}),
          });

          if (!response.ok) {
            const errorText = await response.text().catch(() => 'Unknown error');
            console.error(
              `❌ [ChatsRouter] Background provider stream upstream error: ${response.status} - ${errorText}`
            );
            return;
          }

          const reader = response.body?.getReader() ?? null;
          if (!reader) {
            console.warn('⚠️ [ChatsRouter] Background send stream body unavailable');
            return;
          }

          try {
            while (true) {
              const { done } = await reader.read();
              if (done) {
                break;
              }
            }
          } catch (error) {
            console.warn('⚠️ [ChatsRouter] Background send stream drain stopped:', error);
          }
        } catch (error) {
          console.error('❌ [ChatsRouter] Background provider stream proxy error:', error);
        }
      })();

      res.json({
        success: true,
        sessionId: sessionIdFromBody,
      });
      return;
    }

    applyRemoteSseHeaders(remoteReq, res);
    wrapRemoteSseWrite(remoteReq, res);
    req.params.agentId = normalizedAgentId;
    await executeInvocationHandler(req as any, res as any);
  };

  // Register all routes
  // ===========================================
  // NOTE: Most chat operations are now via p1_system_chat tool.
  // Voice operations are in /voice/* endpoints (see voice-subrouter.ts).
  // Only streaming (SSE) and stop routes remain here.

  // Search handler - provides local full-text search across conversations
  const searchChatsHandler = async (req: Request, res: Response) => {
    try {
      const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!query) {
        return res.status(400).json({
          success: false,
          error: 'Search query parameter "q" is required',
        });
      }

      const limitParam = req.query.limit;
      const parsedLimit = typeof limitParam === 'string' ? parseInt(limitParam, 10) : NaN;
      const limit =
        Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 20;

      const searchService = container.resolve(ConversationSearchService);
      const stats = await searchService.getStats();
      console.log('🔍 [ChatsRouter] Search request:', {
        query,
        limit,
        indexedCount: stats.totalIndexed,
      });

      const results = await searchService.search(query, limit);
      console.log('🔍 [ChatsRouter] Search results:', results.length);

      res.json({
        success: true,
        results: results.map(r => ({
          sessionId: r.sessionId,
          agentId: r.agentId,
          agentName: r.agentName,
          title: r.title,
          snippet: r.snippet,
          lastActivity: r.lastActivity,
          score: r.score,
        })),
        query,
        total: results.length,
      });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Search failed:', error);
      res.status(500).json({
        success: false,
        error: error?.message || 'Search failed',
      });
    }
  };

  const listChatsHandler = async (req: Request, res: Response) => {
    try {
      const limitParam = req.query.limit;
      const parsedLimit = typeof limitParam === 'string' ? parseInt(limitParam, 10) : NaN;
      const limit =
        Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 20;
      const offsetParam = req.query.offset;
      const parsedOffset = typeof offsetParam === 'string' ? parseInt(offsetParam, 10) : NaN;
      const offset = Number.isFinite(parsedOffset) && parsedOffset > 0 ? parsedOffset : 0;
      const agentId =
        typeof req.query.agentId === 'string' && req.query.agentId.trim().length > 0
          ? req.query.agentId.trim()
          : undefined;
      const includeHidden = req.query.includeHidden === 'true';
      const remoteAuthUserEmail =
        typeof req.query.remoteAuthUserEmail === 'string' &&
        req.query.remoteAuthUserEmail.trim().length > 0
          ? req.query.remoteAuthUserEmail.trim()
          : undefined;
      const workspaceId = extractWorkspaceIdFromRequest(req) ?? undefined;
      const historyUserEmailFilter = resolveWorkspaceChatHistoryUserEmailFilter({
        workspaceId,
        remoteAuthUserEmail,
      });

      const result = await chatHistoryService.getRecentConversations({
        ...(agentId ? { agentId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        limit,
        offset,
        sortBy: 'lastActivity',
        sortOrder: 'desc',
        includeMessages: false,
        includeToolExecutions: false,
        includeHidden,
        ...(historyUserEmailFilter ? { remoteAuthUserEmail: historyUserEmailFilter } : {}),
      });

      const durableRuns = await container.resolve(DurableTaskRuntimeStore).list(500);
      const activeSessionMap = buildActiveSessionStateMap(
        getActiveProviderInvocations(),
        durableRuns
      );
      const summaries: RecentConversationSummaryPayload[] = serializeRecentConversationSummaries(
        result.conversations,
        activeSessionMap
      );

      res.json({
        success: true,
        summaries,
        totalCount: result.totalCount,
        lastScanTime: result.lastScanTime?.toISOString(),
        hasMore: result.hasMore,
      });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to list chats:', error);
      res.status(500).json({
        success: false,
        summaries: [],
        totalCount: 0,
        hasMore: false,
        error: error?.message || 'Failed to list chats',
      });
    }
  };

  const getChatHandler = async (req: Request, res: Response) => {
    try {
      const sessionId = req.params.sessionId?.trim();
      if (!sessionId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId is required',
        });
      }

      const explicitAgentId =
        typeof req.query.agentId === 'string' && req.query.agentId.trim().length > 0
          ? req.query.agentId.trim()
          : undefined;

      const parseBooleanQuery = (name: string, defaultValue: boolean): boolean => {
        const value = req.query[name];
        if (typeof value !== 'string') {
          return defaultValue;
        }
        return value === 'true' ? true : value === 'false' ? false : defaultValue;
      };
      const parsePositiveIntQuery = (name: string): number | undefined => {
        const value = req.query[name];
        if (typeof value !== 'string') {
          return undefined;
        }
        const parsed = Number.parseInt(value, 10);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
      };

      const conversation = await chatHistoryService.getConversationById(
        sessionId,
        explicitAgentId,
        {
          includeMessages: parseBooleanQuery('includeMessages', true),
          includeToolExecutions: parseBooleanQuery('includeToolExecutions', true),
          includeFullToolData: parseBooleanQuery('includeFullToolData', false),
          messageLimit: parsePositiveIntQuery('messageLimit') ?? 100,
          messageOffset: parsePositiveIntQuery('messageOffset'),
          toolExecutionLimit: parsePositiveIntQuery('toolExecutionLimit') ?? 100,
          toolExecutionOffset: parsePositiveIntQuery('toolExecutionOffset'),
        }
      );

      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: 'Conversation not found',
        });
      }

      return res.json({
        success: true,
        conversation,
      });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to get chat:', error);
      return res.status(500).json({
        success: false,
        error: error?.message || 'Failed to get chat',
      });
    }
  };

  const initSessionHandler = async (req: Request, res: Response) => {
    const agentIdQuery = req.query?.agentId;
    const bodyAgentId = toTrimmedString(req.body?.agentId);
    const queryAgentId = toTrimmedString(
      Array.isArray(agentIdQuery) ? agentIdQuery[0] : agentIdQuery
    );
    const explicitAgentId = bodyAgentId ?? queryAgentId;
    const workspaceId = extractWorkspaceIdFromRequest(req);
    const normalizedAgentId = await resolveInitSessionAgentId(explicitAgentId, workspaceId);
    console.log('[ChatsRouter] initSession', {
      explicitAgentId: explicitAgentId ?? null,
      workspaceId: workspaceId ?? null,
      normalizedAgentId: normalizedAgentId ?? null,
      path: req.path,
      originalUrl: req.originalUrl,
      query: req.query,
      body: req.body,
    });
    if (!normalizedAgentId) {
      return res.status(400).json({ error: 'agentId or workspaceId is required' });
    }
    const {
      provider,
      model,
      context,
      userInitiated,
      remotelyInitiated,
      focus,
      autoApproveTools,
      remoteAuth,
    } = req.body ?? {};
    const focusRequested = parseSessionFocusFlag(focus);
    const headerRemoteAuth = readRequesterRemoteAuth(req);
    const result = await initializeAgentSession(
      {
        agentId: normalizedAgentId,
        workspaceId,
        provider,
        model,
        context,
        userInitiated,
        remotelyInitiated,
        autoApproveTools,
        remoteAuth:
          remoteAuth && typeof remoteAuth === 'object' && !Array.isArray(remoteAuth)
            ? remoteAuth
            : headerRemoteAuth,
      },
      {
        agentManagementService,
        systemSettingsService,
        storageManager,
        warmSessionManager,
        pendingUserMessageService,
        agentLearningService,
        terminalProfileService,
        taskService,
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
        req.headers[REMOTE_ACCESS_REQUEST_HEADER] === '1' ||
        (typeof req.originalUrl === 'string' && req.originalUrl.includes('/remote-access/'));
      const focusResult =
        remotelyInitiated === true || isRemoteAccessRequest
          ? {
              requested: false,
              deepLinkUrl: null,
              opened: false,
            }
          : await openChatSessionDeepLink({
              desktopService,
              agentId: normalizedAgentId,
              sessionId: result.body.sessionId.trim(),
              focusRequested,
            });
      if (focusRequested && !focusResult.opened) {
        console.warn('⚠️ [ChatsRouter] Requested session focus but deep link open failed:', {
          agentId: normalizedAgentId,
          sessionId: result.body.sessionId.trim(),
          deepLinkUrl: focusResult.deepLinkUrl,
          error: focusResult.error ?? 'unknown',
        });
      }
    }

    res.status(result.status).json(result.body);
  };

  const proactiveExamplePhrasesHandler = async (req: Request, res: Response) => {
    const sessionIdParam =
      typeof req.params?.sessionId === 'string' ? req.params.sessionId : undefined;
    const querySessionId =
      typeof req.query?.sessionId === 'string' && req.query.sessionId.trim().length > 0
        ? req.query.sessionId.trim()
        : undefined;
    const bodySessionId =
      typeof req.body?.sessionId === 'string' && req.body.sessionId.trim().length > 0
        ? req.body.sessionId.trim()
        : undefined;
    const sessionId =
      (typeof sessionIdParam === 'string' && sessionIdParam.trim().length > 0
        ? sessionIdParam.trim()
        : undefined) ??
      bodySessionId ??
      querySessionId ??
      'hidden';

    const queryAgentId = typeof req.query?.agentId === 'string' ? req.query.agentId : undefined;
    const bodyAgentId = typeof req.body?.agentId === 'string' ? req.body.agentId : undefined;
    const explicitAgentId = bodyAgentId ?? queryAgentId;
    const resolvedAgentId =
      (sessionId !== 'hidden'
        ? resolveAgentIdForSession(sessionId, explicitAgentId, storageManager)
        : null) ??
      explicitAgentId ??
      null;

    if (!resolvedAgentId || resolvedAgentId.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'agentId is required (or inferable from sessionId)',
      });
    }

    // Keep the existing authenticated contract for older clients during rollout.
    // Proactive generation is retired; this endpoint performs no background work.
    return res.status(200).json({
      success: true,
      sessionId,
      agentId: resolvedAgentId.trim(),
      phrases: [],
    });
  };

  const readOversight = async (scope: NonNullable<RemoteAccessRequest['authorizedApprovalOversight']>) => {
      await toolApprovalService.ensureStorageLoaded();
      const conversation = await chatHistoryService.getConversationById(scope.sessionId, scope.agentId, {
        includeMessages: false, includeToolExecutions: false, includeFullToolData: false,
      });
      if (!conversation || conversation.agentId !== scope.agentId) throw new Error('Original chat unavailable');
      const taskId = conversation.taskId || (conversation.sessionContext as { taskId?: string })?.taskId;
      const task = taskId ? await taskService.getTask(taskId) : null;
      if (task && task.source !== `workspace:${scope.workspaceId}`) throw new Error('Original task workspace changed');
      const entries = toolApprovalService.listPendingApprovalsForSession(scope.sessionId)
        .filter(entry => entry.agentId === scope.agentId);
      return {
        context: {
          agentId: scope.agentId, sessionId: scope.sessionId, deviceId: scope.deviceId,
          workspaceId: scope.workspaceId,
          chatPath: `/employees/${encodeURIComponent(scope.deviceId)}/chats/${encodeURIComponent(scope.sessionId)}`,
          ...(task ? { taskId: task.id, ...(task.ticketId ? { ticketId: task.ticketId } : {}), taskName: task.name } : {}),
        },
        actions: entries.map(entry => ({
          id: entry.id, type: entry.pausedType === 'manual' ? 'manual' as const : 'tool' as const,
          status: entry.status, agentId: entry.agentId, sessionId: entry.sessionId,
          createdAt: new Date(entry.requestedAt), message: entry.message,
          riskScore: entry.riskScore,
          approvalRequest: typeof entry.arguments.x_aglit_ai_tool_reason === 'string'
            ? entry.arguments.x_aglit_ai_tool_reason : entry.approvalRequest,
          tool: { name: entry.toolName, presentation: entry.presentation,
            arguments: { action: entry.arguments.action } },
        })),
        hold: wasSessionUserCancelled(scope.sessionId) || !!(task && task.status !== 'active'),
        requesterEmail: task?.requestedByEmail,
      };
    };
  const oversight = createApprovalOversightHandlers({
    read: readOversight,
    audit: async (scope, id, action) => {
      await chatHistoryService.logUserMessage(scope.sessionId, scope.agentId, {
        content: `Requested ${action} for pending tool.`, timestamp: new Date(),
        metadata: { source: 'approval_oversight_decision', toolExecutionId: id,
          decision: action, actorEmail: scope.actorEmail, workspaceId: scope.workspaceId,
          deviceId: scope.deviceId },
      });
    },
    confirm: async (scope, id, action) => {
      if (action === 'reject') return true;
      const entry = toolApprovalService.getPendingApproval(id);
      if (!entry || entry.agentId !== scope.agentId || entry.sessionId !== scope.sessionId) return false;
      const result = await requireBiometricToolApproval({
        cacheKey: `${scope.sessionId}:${id}`, cacheTtlMs: 0,
        reason: entry.approvalRequest || `Approve ${entry.presentation.displayName}`,
        systemSettingsService,
      });
      return result.success;
    },
    decide: async (scope, id, action) => {
      const decisionGuard = async () => {
        const snapshot = await readOversight(scope);
        const original = toolApprovalService.getPendingApproval(id);
        if (snapshot.hold || snapshot.requesterEmail?.toLowerCase() !== scope.actorEmail ||
            wasSessionUserCancelled(scope.sessionId) || !original ||
            original.agentId !== scope.agentId || original.sessionId !== scope.sessionId ||
            original.pausedType === 'manual') throw new Error('Original decision is held or denied');
      };
      // Reuse the original authoritative native resolver. No fallback arguments,
      // manual action, skipTouchId, autoapproval or blanket endpoint is provided.
      const entry = toolApprovalService.getPendingApproval(id);
      if (!entry || entry.agentId !== scope.agentId || entry.sessionId !== scope.sessionId ||
          entry.pausedType === 'manual' || wasSessionUserCancelled(scope.sessionId)) return false;
      if (action === 'approve') {
        const result = await agentManagementService.approvePendingTool(scope.agentId, id, undefined, undefined, decisionGuard);
        if (result.isError) return false;
      } else {
        await agentManagementService.rejectPendingTool(scope.agentId, id, 'Rejected from approval oversight.', { decisionGuard });
      }
      return !toolApprovalService.getPendingApproval(id);
    },
  });

  baseRouter.registerRoutes([
    { path: '/:sessionId/approval-oversight', method: 'GET', handler: oversight.inventory },
    { path: '/:sessionId/approval-oversight/decision', method: 'POST', handler: oversight.decision },
    {
      path: '/init',
      method: 'POST',
      handler: initSessionHandler,
    },
    {
      path: '/proactive-example-phrases',
      method: 'POST',
      handler: proactiveExamplePhrasesHandler,
    },
    {
      path: '/:sessionId/proactive-example-phrases',
      method: 'POST',
      handler: proactiveExamplePhrasesHandler,
    },
    {
      path: '/',
      method: 'GET',
      handler: listChatsHandler,
    },
    // Search chats (local full-text search)
    {
      path: '/search',
      method: 'GET',
      handler: searchChatsHandler,
    },
    // Active sessions stream (SSE)
    {
      path: '/active',
      method: 'GET',
      handler: activeSessionsStreamHandler,
      streaming: true,
    },
    {
      path: '/:sessionId/viewed-update',
      method: 'GET',
      handler: createChatViewedUpdateHandler(container.resolve(FileStorageManager)),
    },
    {
      path: '/:sessionId/viewed-update',
      method: 'POST',
      handler: createChatViewedUpdateHandler(container.resolve(FileStorageManager)),
    },
    {
      path: '/:sessionId',
      method: 'GET',
      handler: getChatHandler,
    },
    // Provider invocation stream (SSE for starting sessions)
    {
      path: '/stream',
      method: 'POST',
      handler: providerStreamAliasHandler,
    },
    {
      path: '/send',
      method: 'POST',
      handler: providerStreamAliasHandler,
    },
    // Provider invocation stream (SSE for starting sessions)
    {
      path: '/:agentId/stream',
      method: 'POST',
      handler: executeInvocationHandler,
    },
    // Session events stream (SSE)
    {
      path: '/:sessionId/events/stream',
      method: 'GET',
      handler: sessionEventsStreamHandler,
      streaming: true,
    },
    // Stop session (needs immediate HTTP response)
    {
      path: '/:sessionId/stop',
      method: 'POST',
      handler: stopSessionHandler,
    },
    {
      path: '/:sessionId/voice-mode',
      method: 'POST',
      handler: updateVoiceModeHandler,
    },
    // Queue a pending user message to be injected into the next tool response
    {
      path: '/:sessionId/pending-message',
      method: 'POST',
      handler: queuePendingUserMessageHandler,
    },
  ]);

  // Remote camera routes (for desktop UI camera capture)

  const startRemoteCameraHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;
      const agentId = req.query.agentId as string | undefined;

      if (!sessionId) {
        return res.status(400).json({ success: false, error: 'Session ID is required' });
      }

      const { streamId, deviceLabel, fps, width, height } = req.body ?? {};

      if (!streamId) {
        return res.status(400).json({ success: false, error: 'streamId is required' });
      }

      const stream = await remoteCameraService.confirmStreamStarted({
        streamId,
        deviceLabel,
        fps,
        width,
        height,
      });

      if (!stream) {
        return res.status(404).json({
          success: false,
          error: 'Stream not found. The remote camera request may have expired.',
        });
      }

      console.log(`📷 [DesktopChat] Remote camera started: ${streamId} for session ${sessionId}`);
      res.json({ success: true, streamId: stream.streamId });
    } catch (error: any) {
      console.error('❌ [DesktopChat] Failed to start remote camera:', error);
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to start remote camera',
      });
    }
  };

  const uploadRemoteCameraFrameHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;

      if (!sessionId) {
        return res.status(400).json({ success: false, error: 'Session ID is required' });
      }

      let streamId: string | undefined;
      let frameData: Buffer | undefined;
      let timestamp: number | undefined;
      let width: number | undefined;
      let height: number | undefined;

      // Handle JSON with base64-encoded frame
      if (req.body?.frame && typeof req.body.frame === 'string') {
        streamId = req.body.streamId;
        let base64Data = req.body.frame;
        if (base64Data.startsWith('data:')) {
          const commaIndex = base64Data.indexOf(',');
          if (commaIndex > 0) {
            base64Data = base64Data.substring(commaIndex + 1);
          }
        }
        try {
          frameData = Buffer.from(base64Data, 'base64');
        } catch {
          return res.status(400).json({ success: false, error: 'Invalid base64 frame data' });
        }
        timestamp = req.body.timestamp;
        width = req.body.width;
        height = req.body.height;
      }

      if (!streamId) {
        return res.status(400).json({ success: false, error: 'streamId is required' });
      }

      if (!frameData || frameData.length === 0) {
        return res.status(400).json({ success: false, error: 'frame data is required' });
      }

      const result = await remoteCameraService.processFrame(
        streamId,
        frameData,
        timestamp,
        width,
        height
      );

      if (!result.success) {
        const statusCode = result.error?.includes('too large') ? 413 : 400;
        return res.status(statusCode).json({ success: false, error: result.error });
      }

      res.json({ success: true, frameId: result.frameId });
    } catch (error: any) {
      console.error('❌ [DesktopChat] Failed to process remote camera frame:', error);
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to process frame',
      });
    }
  };

  const stopRemoteCameraHandler = async (req: Request, res: Response) => {
    try {
      const { sessionId } = req.params;

      if (!sessionId) {
        return res.status(400).json({ success: false, error: 'Session ID is required' });
      }

      const { streamId, reason } = req.body ?? {};

      if (!streamId) {
        return res.status(400).json({ success: false, error: 'streamId is required' });
      }

      const stopped = await remoteCameraService.stopStream(streamId, reason || 'user_stopped');

      console.log(
        `📷 [DesktopChat] Remote camera stopped: ${streamId} (reason: ${reason || 'user_stopped'})`
      );
      res.json({ success: stopped });
    } catch (error: any) {
      console.error('❌ [DesktopChat] Failed to stop remote camera:', error);
      res.status(500).json({
        success: false,
        error: error?.message || 'Failed to stop remote camera',
      });
    }
  };

  const stopDesktopLiveStreamHandler = async (req: Request, res: Response) => {
    try {
      if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
        return;
      }
      const { sessionId } = req.params;
      const streamId = typeof req.body?.streamId === 'string' ? req.body.streamId.trim() : '';
      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim().length > 0
          ? req.body.reason.trim()
          : undefined;
      const requestedAgentId =
        typeof req.body?.agentId === 'string' && req.body.agentId.trim().length > 0
          ? req.body.agentId.trim()
          : '';

      if (!sessionId || !streamId || !requestedAgentId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId, streamId, and agentId are required',
        });
      }
      if (!desktopService) {
        return res.status(503).json({
          success: false,
          error: 'DesktopService is not available',
        });
      }

      await desktopService.stopDesktopStream(requestedAgentId, sessionId, streamId, reason);
      return res.json({ success: true });
    } catch (error: any) {
      console.error('❌ [DesktopChat] Failed to stop desktop live stream:', error);
      return res.status(500).json({
        success: false,
        error: error?.message || 'Failed to stop desktop live stream',
      });
    }
  };

  const listEmployeeStreamDevicesHandler = async (req: Request, res: Response) => {
    const agentId = typeof req.query.agentId === 'string' ? req.query.agentId.trim() : '';
    const primaryLaptopDeviceId =
      typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '';
    if (!agentId || !primaryLaptopDeviceId) {
      return res.status(400).json({ error: 'Explicit agentId and deviceId are required' });
    }
    const registeredLaptop = managedDeviceRegistrations.devices.find(
      candidate => candidate.descriptor.deviceId === primaryLaptopDeviceId
    );
    const registeredWorkspaceIds = registeredLaptop?.workspaceIds ?? [];
    if (registeredWorkspaceIds.length !== 1) {
      return res.status(403).json({
        error: 'Employee device must resolve to exactly one internal assignment scope',
      });
    }
    const workspaceId = registeredWorkspaceIds[0]!;
    let assignments;
    try {
      assignments = await getManagedWorkspaceDeviceAssignments(storageManager, workspaceId);
    } catch {
      return res.status(503).json({ error: 'Workspace device registration is unavailable' });
    }
    try {
      const inventory = resolveEmployeeDeviceInventory(managedDeviceRegistrations, assignments, {
        workspaceId,
        agentId,
        primaryLaptopDeviceId,
      });
      const participants = await listChatDesktopParticipants(
        storageManager,
        managedDeviceRegistrations,
        assignments,
        {
          workspaceId,
          agentId,
          primaryLaptopDeviceId,
          sessionId: req.params.sessionId,
        },
        assignments.some(
          assignment => assignment.agentId === agentId && assignment.managerEmployeeId
        )
          ? await taskService.resolveTaskBySessionId(req.params.sessionId)
          : null
      );
      return res.json({ ...inventory, participants });
    } catch {
      return res
        .status(403)
        .json({ error: 'No registered device assignment matches this employee scope' });
    }
  };

  const startDesktopLiveStreamHandler = async (req: Request, res: Response) => {
    try {
      if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
        return;
      }
      const { sessionId } = req.params;
      const requestedAgentId =
        typeof req.body?.agentId === 'string' && req.body.agentId.trim().length > 0
          ? req.body.agentId.trim()
          : '';
      const requestScopedAgentId =
        typeof (req as Request & { agentId?: unknown }).agentId === 'string' &&
        (req as Request & { agentId?: string }).agentId!.trim().length > 0
          ? (req as Request & { agentId?: string }).agentId!.trim()
          : '';
      const resolvedAgentId = requestedAgentId || requestScopedAgentId || 'root-agent';
      const displayId =
        typeof req.body?.displayId === 'number' && Number.isFinite(req.body.displayId)
          ? req.body.displayId
          : null;
      const streamTransport =
        req.body?.streamTransport === 'frames' || req.body?.streamTransport === 'frame'
          ? 'frames'
          : 'webrtc';

      if (!sessionId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId is required',
        });
      }
      if (!desktopService) {
        return res.status(503).json({
          success: false,
          error: 'DesktopService is not available',
        });
      }

      const resolvedDisplayId = displayId ?? 1;
      const streamId = `display-${resolvedDisplayId}`;
      const label = `Desktop #${resolvedDisplayId}`;
      const captureTarget = { type: 'display' as const, displayId: resolvedDisplayId };
      const displayBounds = await withDesktopStartTimeout(
        resolveDesktopDisplayBounds(desktopService, resolvedDisplayId),
        1500,
        undefined,
        () =>
          console.warn('[DesktopChat] Timed out resolving desktop display bounds', {
            sessionId,
            displayId: resolvedDisplayId,
          })
      );

      if (streamTransport !== 'webrtc') {
        await desktopService.ensureDesktopStreamStarted({
          agentId: resolvedAgentId,
          sessionId,
          streamId,
          label,
          streamType: 'desktop',
          captureTarget,
          alwaysOn: true,
        });
      }

      const interactiveStartedAt = Date.now();
      const interactiveResult = await withDesktopStartTimeout<DesktopStartInteractiveResult>(
        desktopService.startInteractiveCapture({
          agentId: resolvedAgentId,
          sessionId,
          streamId,
          streamType: 'desktop',
          captureTarget,
          streamTransport,
          label,
          intervalMs: 66,
        }),
        3500,
        { success: true, pending: true },
        () =>
          console.warn('[DesktopChat] Desktop live stream start still pending', {
            sessionId,
            streamId,
            resolvedAgentId,
            displayId: resolvedDisplayId,
            streamTransport,
            elapsedMs: Date.now() - interactiveStartedAt,
          })
      );

      if (!interactiveResult.success) {
        return res.status(500).json({
          success: false,
          error: interactiveResult.message || 'Failed to start desktop live stream',
        });
      }

      const seededFirstFrame =
        interactiveResult.pending === true
          ? null
          : await withDesktopStartTimeout(
              desktopService.seedInteractiveStreamFrame({
                agentId: resolvedAgentId,
                sessionId,
                streamId,
                streamType: 'desktop',
                captureTarget,
                streamTransport,
                label,
                metadata: {
                  displayId: resolvedDisplayId,
                  displayBounds,
                  source: 'start_desktop_live_stream',
                },
              }),
              1500,
              null,
              () =>
                console.warn('[DesktopChat] Timed out seeding desktop stream first frame', {
                  sessionId,
                  streamId,
                  resolvedAgentId,
                  displayId: resolvedDisplayId,
                  streamTransport,
                })
            );

      return res.json({
        success: true,
        streamId,
        displayId: resolvedDisplayId,
        ...(displayBounds ? { displayBounds } : {}),
        streamTransport,
        pending: interactiveResult.pending === true,
        seededFirstFrame: Boolean(seededFirstFrame),
        ...(seededFirstFrame?.hostPath ? { seededFirstFramePath: seededFirstFrame.hostPath } : {}),
        ...(seededFirstFrame?.timestamp
          ? { seededFirstFrameTimestamp: seededFirstFrame.timestamp }
          : {}),
      });
    } catch (error: any) {
      console.error('❌ [DesktopChat] Failed to start desktop live stream:', error);
      return res.status(500).json({
        success: false,
        error: error?.message || 'Failed to start desktop live stream',
      });
    }
  };

  baseRouter.registerRoutes([
    {
      path: '/:sessionId/remote-camera/start',
      method: 'POST',
      handler: startRemoteCameraHandler,
    },
    {
      path: '/:sessionId/remote-camera/frames',
      method: 'POST',
      handler: uploadRemoteCameraFrameHandler,
    },
    {
      path: '/:sessionId/remote-camera/stop',
      method: 'POST',
      handler: stopRemoteCameraHandler,
    },
    {
      path: '/:sessionId/live-streams/devices',
      method: 'GET',
      handler: listEmployeeStreamDevicesHandler,
    },
    {
      path: '/:sessionId/live-streams/desktop/start',
      method: 'POST',
      handler: startDesktopLiveStreamHandler,
    },
    {
      path: '/:sessionId/live-streams/desktop/stop',
      method: 'POST',
      handler: stopDesktopLiveStreamHandler,
    },
  ]);

  addRemoteDesktopWebRtcRoutes(baseRouter.getRawRouter(), {
    securityMiddleware: [],
    logPrefix: 'ChatsRouter',
    routePrefix: '',
  });
  console.log('✅ [ChatsRouter] Registered all chat routes');

  return baseRouter.getRouter();
}
