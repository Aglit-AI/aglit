import { buildEmployeeChatPath } from '@aglit-ai/types';
import { getTaskDefinitionEmployeeId } from '../services/task/task-definition-contract';
import { listNativeEmployeeConversations, hydrateNativeConversation, isNativeHistoryDeliveryTarget, NativeHistoryAccessError } from '../services/provider/codex-session-history';
import { readModelUsage, withLatestTurnFailures } from '../services/task/task-session-lifecycle';
import { assertNativeHistoryRequestAccess, isNativeHistoryIpcRequest, nativeHistoryRequestBinding, normalizeNativeHistorySelectors, projectNativeActivity, projectNativeHistoryResponse, readNativeActivityThreadId } from '../middleware/native-history-routing';
import { subscribeSessionEvents, sessionEventReplayState } from '../services/chat/chat-orchestrator-service';
import { customerPhoneScope } from '../services/devices/customer-phone-scope';
import { desktopTeamExtension } from '../edition';
import { isSourceDevelopmentSdkOperator, isSourceDevelopmentSdkRuntime } from '../../source-development-sdk-operator';
import { isAuthenticatedLocalSdkRequest } from '../services/sdk/local-sdk-authorization';
import { customerGuestConsoleReceipt } from '../services/sdk/customer-guest-console-principal';
import { resolveInitSessionEmployeeId } from '../services/chat/session-init-agent-resolver';
import { createChatViewedUpdateHandler } from './chat-viewed-update-handler';
import { createChatStarPreferencesHandler } from './chat-star-preferences-handler';
import { findNotificationPresentation } from '../services/remote/notification-presentation-journal';
import { approvalOversightDecisionBlock, createApprovalOversightHandlers } from './approval-oversight-handler';
import { createCodexNativeVoiceHandler, prepareInitializedNativeVoice } from './codex-native-voice-handler';
import { requireBiometricToolApproval } from '../services/tool/first-party-providers/system/tools/biometric-approval';
import { createPendingChatMessageHandler } from './pending-chat-message-handler';
import { streamTaskChanges } from './task-changes-stream';
import { TodoAttentionProjection, scopeTodoAttention } from '../services/task/todo-attention-projection';
import { streamDeviceChanges } from './device-changes-stream';
import {
  resolveEmployeeDeviceInventory,
} from '../services/devices/registered-device-service';
import { Request, Response } from 'express';
import * as fs from 'fs';
import { createHash } from 'crypto';
import multer from 'multer';
import * as os from 'os';
import * as path from 'path';
import { resolveToolIcon, type SessionActivitySnapshotEvent } from '@aglit-ai/types';
import { container } from 'tsyringe';

import { EmployeeManagementService } from '../services/agent/employee-management-service';
import { PausedToolService } from '../runtime/desktop-approvals';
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
import { persistSessionTerminalState } from '../runtime/desktop-conversation-lifecycle';
import { withTaskLifecycleActor } from '../services/chat/task-lifecycle-context';
import { readSessionConfig, updateSessionVoiceMode } from '../services/chat/chat-history-service';
import { readProjectSurface } from '../services/provider/project-surface';
import { PendingUserMessageService } from '../services/chat/pending-user-message-service';
import { chatChecklist } from '../services/chat/chat-checklist';
import { SessionTodoService } from '../services/chat/session-todo-service';
import { WindowRecordingService } from '../services/core/window/window-recording-service';
import { DesktopService } from '../services/core/desktop-automation-service';
import { installSessionHints, parseSessionHints } from '../services/tool/session-hints';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { TerminalService } from '../services/core/terminal/terminal-automation-service';
import { LiveStreamControllerService } from '../services/live-stream/live-stream-controller-service';
import { LiveStreamEventStore } from '../runtime/desktop-streams';
import { StreamStateRepository } from '../runtime/desktop-streams';
import { BrowserProfileService } from '../services/profile/browser-profile-service';
import { createProviderRequestHandler } from '../services/provider/provider-request-handler';
import { SystemSettingsService } from '../services/system-settings-service';
import { ConversationSearchService } from '../services/chat/conversation-search-service';
import { ChatHistoryService } from '../services/chat/chat-history-service';
import { sendTimedChatDetailResponse } from '../services/chat/chat-detail-response-timing';
import { projectCompactChatHistory } from '../services/chat/compact-chat-history';
import { initializeAgentSession } from '../services/chat/session-init-service';
import { readAuthenticatedInitRemoteAuth, readVerifiedSquadCreationScope } from './session-init-auth';
import { getRestrictedTeamRole, getVerifiedRemoteWorkerEmail } from './remote-worker-api-gate';
import { claimDelegatedFirstMessage } from './delegated-chat-start';

// A client retries chat creation with the same clientRequestId when a relay or
// API restart hides the first answer. Replay that answer to the same principal
// and agent instead of creating a second chat.
type InitSessionOutcome = { status: number; body: any };
const INIT_SESSION_REPLAY_TTL_MS = 10 * 60_000;
const INIT_SESSION_REPLAY_LIMIT = 1000;
const initSessionReplays = new Map<string, { expiresAt: number; outcome: Promise<InitSessionOutcome> }>();
function initSessionReplayKey(clientRequestId: unknown, principal: string, employeeId: string, scopeKey?: string): string | null {
  if (typeof clientRequestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientRequestId)) {
    return null;
  }
  return JSON.stringify([principal, employeeId, clientRequestId.toLowerCase(), scopeKey]);
}
function rememberInitSession(key: string, outcome: Promise<InitSessionOutcome>): void {
  const now = Date.now();
  for (const [existing, entry] of initSessionReplays) {
    if (entry.expiresAt <= now || initSessionReplays.size >= INIT_SESSION_REPLAY_LIMIT) initSessionReplays.delete(existing);
    else break;
  }
  initSessionReplays.set(key, { expiresAt: now + INIT_SESSION_REPLAY_TTL_MS, outcome });
  // Only a created chat is replayed; a failed attempt may be retried for real.
  void outcome.then(
    result => { if (result.status < 200 || result.status >= 300) initSessionReplays.delete(key); },
    () => initSessionReplays.delete(key)
  );
}
import {
  getAgentSessionPath,
  readSessionEmployeeIdFromPath,
} from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { getConfiguredTeamId } from '../services/remote/configured-team';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { TaskService } from '../services/task/task-service';
import { DurableTaskRuntimeStore } from '../runtime/desktop-task-runtime';
import {
  buildActiveSessionStateMap,
  type RecentConversationSummaryPayload,
  serializeRecentConversationSummaries,
  serializeRecentConversationSummary,
} from '@aglit-ai/runtime-api/node/conversations/recent-conversation-summary';
import { BaseRouter, BaseRouterConfig } from '../utils/base-router';
import { createTypedHandler } from '../utils/typed-handler';
import { RemoteCameraService } from '../services/core/camera/remote-camera-service';
import { openChatSessionDeepLink, parseSessionFocusFlag } from '../utils/chat-session-focus';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import { getAuthenticatedRemoteChannel } from '../middleware/remote-channel-principal';
import { assertSessionNotReassigning } from '../services/devices/task-reassignment-state';
import { readHandoffChatQuery, registerHandoffChatReader, relayHandoffChatRead } from '../services/devices/task-handoff-chat-read';
import {
  applyRemoteSseHeaders,
  wrapRemoteSseWrite,
  writeRemoteSseComment,
  writeRemoteSseData,
} from './remote-access-sse';
import { addRemoteDesktopWebRtcRoutes } from './remote-desktop-webrtc-subrouter';
import { createSessionEventsSseLifecycle } from './session-events-sse-lifecycle';
import { admitChatRead, ChatReadBusyError } from '../services/chat/chat-read-admission';
import type { ActiveSessionSnapshot } from '@aglit-ai/types';

const nativeActivityLifecycleEvents = new Set(['follow_up_received', 'session_finalized', 'session_stop', 'session_end']);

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


const toTrimmedString = (value: unknown): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;

const REMOTE_ACCESS_REQUEST_HEADER = 'x-aglit-remote-access-request';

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
  employeeManagementService?: EmployeeManagementService;
  sessionOrchestratorService?: ChatOrchestratorService;
  liveStreamStateService?: StreamStateRepository;
  liveStreamControllerService?: LiveStreamControllerService;
  storageManager?: FileStorageManager;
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


export const resolveTeamChatHistoryUserEmailFilter = (params: {
  authorizedTeamScope?: boolean;
  remoteAuthUserEmail?: string;
}): string | undefined => {
  // The consolidated remote-access boundary has already authenticated the caller and authorized
  // the workspace before this handler runs. Within that scope, chats are shared workspace records,
  // so filtering by the email that created a chat would hide it from other authorized subscribers.
  if (params.authorizedTeamScope === true) {
    return undefined;
  }

  const normalizedEmail = params.remoteAuthUserEmail?.trim().toLowerCase();
  return normalizedEmail || undefined;
};

export function createChatsRouter(deps: ChatsRouterDependencies = {}, config?: BaseRouterConfig) {
  if (process.env.NODE_ENV === 'development') queueMicrotask(() => {
    // A rejected router candidate is removed from require.cache before this runs.
    // Publish the explicit service boundary only after its owner was accepted.
    if (require.cache[__filename] !== module) return;
    try {
      const helper = path.join(__dirname, '../../source-service-hmr');
      const owner = (process as any)[Symbol.for('aglit.source-service-hmr.v1')];
      if (owner && owner.version !== 7) {
        delete require.cache[require.resolve(helper)];
        delete require.cache[require.resolve(path.join(__dirname, '../../hmr-service-methods'))];
      }
      require(helper).installSourceServiceHmr();
    }
    catch (error) { console.warn('[source-api] Service HMR unavailable:', error); }
  });
  // ===========================================
  // Resolve all dependencies from container (deps allows overrides for testing)
  // ===========================================
  const employeeManagementService =
    deps.employeeManagementService || container.resolve(EmployeeManagementService);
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

  const liveStreamEventStore = container.resolve(LiveStreamEventStore);
  const sessionTodoService = container.resolve(SessionTodoService);
  const systemSettingsService = container.resolve(SystemSettingsService);
  const pendingUserMessageService = container.resolve(PendingUserMessageService);
  const taskService = container.resolve(TaskService);

  const chatHistoryService = container.resolve(ChatHistoryService);
  const todoAttentionProjection = new TodoAttentionProjection({
    storage: container.resolve(FileStorageManager), tasks: taskService, todos: sessionTodoService,
    conversations: chatHistoryService, approvals: toolApprovalService,
  });
  const browserProfileService = container.resolve(BrowserProfileService);

  const { handler: executeInvocationHandler, processQueuedMessages } = createProviderRequestHandler(
    {
      employeeManagementService,
      sessionOrchestratorService,
      storageManager,
      toolApprovalService,
      toolsProviderService,
      desktopService,
      terminalService,
      desktopCapturerService,
      liveStreamStateService,
      liveStreamEventStore,
      sessionTodoService,
      pendingUserMessageService,
      systemSettingsService,
      browserProfileService,

    }
  );

  // Active sessions stream subscribers
  const activeSessionsStreamSubscribers = new Set<
    (sessions: any[], reason: ActiveSessionsChangeReason) => void
  >();

  const resolveEmployeeIdForSession = (
    sessionId: string,
    explicitEmployeeId: string | undefined,
    storageMgr: FileStorageManager | undefined
  ): string | null => {
    if (explicitEmployeeId && explicitEmployeeId.trim().length > 0) {
      const scopedEmployeeId = explicitEmployeeId.trim();
      if (!storageMgr) {
        return null;
      }
      try {
        const scopedSessionPath = getAgentSessionPath(storageMgr, scopedEmployeeId, sessionId, {
          ensureParent: false,
        });
        if (!fs.existsSync(scopedSessionPath)) {
          return null;
        }
        return readSessionEmployeeIdFromPath(scopedSessionPath) === scopedEmployeeId
          ? scopedEmployeeId
          : null;
      } catch (error) {
        console.warn(
          `⚠️ [ChatsRouter] Failed to verify scoped session ${sessionId} for agent ${scopedEmployeeId}:`,
          error
        );
        return null;
      }
    }

    const active = getActiveProviderInvocations().find(
      snapshot => snapshot.sessionId === sessionId && typeof snapshot.employeeId === 'string'
    );

    if (active?.employeeId) {
      return active.employeeId;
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
      return readSessionEmployeeIdFromPath(sessionPath);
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

      if (String(req.query.changes) === 'true') {
        streamDeviceChanges(req, res, container.resolve(FileStorageManager));
        return;
      }
      if (String(req.query.tasksOnly) === 'true') {
        await streamTaskChanges(req, res, container.resolve(FileStorageManager));
        return;
      }

      const canDeliverSession = async (
        sessionId: string | undefined,
        employeeId: string | undefined
      ): Promise<boolean> => {
        if (!sessionId) return false;
        const localScope=customerGuestConsoleReceipt(req);
        if(localScope)return Boolean(employeeId&&localScope.canReadSession(sessionId,employeeId));
        const scope = remoteReq.authorizedSessionEventScope;
        if (!scope) return !remoteReq.remoteUser && !remoteReq.remoteSession;
        return (
          !!employeeId && !!(await scope.canAccessAttention?.({ employeeId, sessionId, recipientEmails: [] }))
        );
      };

      // Send initial list of active sessions. Do not filter by agent ID here:
      // remote scoped chats can involve legacy, scoped, and primary assistant
      // agent IDs while still referring to the same live session surface.
      const filterSessions = async (sessions: ActiveSessionSnapshot[]) => {
        const allowed = await Promise.all(sessions.map(session =>
          canDeliverSession(session.sessionId, session.employeeId)));
        return sessions.filter((_, index) => allowed[index]);
      };
      if (String(req.query.todoAttention) === 'true') {
        const follow = String(req.query.follow) === 'true';
        let lastFrame = '';
        // Each frame is a full scoped inventory; identical frames are not re-sent.
        const writeAttention = async (rowsOnly = false): Promise<boolean> => {
          const sessions = await filterSessions(getActiveProviderInvocations(false, 'device', toolApprovalService));
          let frame: Record<string, unknown>;
          try {
            const inventory = await (rowsOnly ? todoAttentionProjection.readRows() : todoAttentionProjection.read());
            const rows = await scopeTodoAttention(inventory, canDeliverSession);
            frame = { type: 'sessions', sessions, ...rows, ...(follow ? { follow: true } : {}) };
          } catch {
            frame = { type: 'sessions', sessions, todoAttentionIncomplete: true, ...(follow ? { follow: true } : {}) };
          }
          if (rowsOnly && lastFrame) return true;
          const serialized = JSON.stringify(frame);
          if (serialized === lastFrame) return true;
          lastFrame = serialized;
          return res.destroyed ? false : writeRemoteSseData(remoteReq, res, frame);
        };
        if (!follow) {
          await writeAttention(!todoAttentionProjection.isReady());
          res.end();
          return;
        }
        // Follow: push the inventory after each change that can alter it. No timers.
        let closed = false;
        let writing = false;
        let again = false;
        const release = todoAttentionProjection.subscribe(() => void push());
        const heartbeat = setInterval(() => {
          if (!writeRemoteSseComment(remoteReq, res)) close();
        }, 30_000);
        const close = () => {
          if (closed) return;
          closed = true;
          release();
          clearInterval(heartbeat);
          if (!res.writableEnded) res.end();
        };
        const push = async (): Promise<void> => {
          if (closed) return;
          if (writing) {
            again = true;
            return;
          }
          writing = true;
          try {
            do {
              again = false;
              if (!(await writeAttention())) close();
            } while (again && !closed);
          } finally {
            writing = false;
          }
        };
        req.once('aborted', close);
        res.once('close', close);
        if (!todoAttentionProjection.isReady()) await writeAttention(true);
        await push();
        return;
      }
      // Retained-generation relays forward original delivery IDs to this handler.
      // Viewers may have either the delivery chat or its native thread open.
      const ownerRelay = isOwnerSessionEventRelay(req);
      const presentationStorage = container.resolve(FileStorageManager);
      const includeNativeActivity = (sessions: ActiveSessionSnapshot[]) =>
        ownerRelay ? sessions : sessions.flatMap(session => {
          const sourceId = session.sessionId;
          const threadId = sourceId && readNativeActivityThreadId(presentationStorage, session.employeeId, sourceId);
          return sourceId && threadId
            ? [session, projectNativeActivity(session, sourceId, threadId)]
            : [session];
        });
      const initialSessions = await filterSessions(getActiveProviderInvocations());
      if (res.destroyed || res.writableEnded) return;
      writeRemoteSseData(remoteReq, res, { type: 'sessions', sessions: includeNativeActivity(initialSessions) });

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
      let snapshotRevision = 0;
      subscriber = async (sessions: ActiveSessionSnapshot[], changeReason: ActiveSessionsChangeReason) => {
        if (res.writableEnded) {
          cleanup();
          return;
        }
        void synchronizeOwners();
        const revision = ++snapshotRevision;
        const visible = await filterSessions(sessions);
        if (cleanedUp || revision !== snapshotRevision) return;
        if (
          !writeRemoteSseData(remoteReq, res, {
            type: 'sessions',
            sessions: includeNativeActivity(visible),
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
      globalSub = async (sid, aid, evt) => {
        if (cleanedUp) return;
        if (evt.type !== 'chat_attention' && !await canDeliverSession(sid, aid)) return;
        if (evt.type === 'task_chat_ready' || evt.type === 'chat_attention') {
          const data = evt.data as Record<string, unknown> | undefined;
          const scope = remoteReq.authorizedSessionEventScope;
          // Live attention and task-ready events inherit only the consolidated middleware's
          // authenticated scope. Routing inputs and frontend filtering are not authorization.
          if (
            !scope ||
            !data ||
            !aid ||
            data.employeeId !== aid ||
            data.sessionId !== sid ||
            data.deviceId !== scope.deviceId
          )
            return;
          if (evt.type === 'chat_attention') {
            const audience = evt.__attentionAudience as { recipientEmails?: unknown } | undefined;
            if (
              !Array.isArray(audience?.recipientEmails) ||
              !audience.recipientEmails.every((email: unknown) => typeof email === 'string') ||
              !await scope.canAccessAttention?.({
                employeeId: aid,
                sessionId: sid,
                recipientEmails: audience.recipientEmails,
              })
            )
              return;
          }
        }
        if (cleanedUp) return;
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
        const envelope = {
          type: 'session_event',
          sessionId: sid,
          employeeId: aid,
          event: ownerRelay ? evt : clientEvent,
        };
        // Forward lifecycle to the thread as well so an idle dock card sees
        // follow-ups and finalization without needing its own transcript stream.
        const threadId = !ownerRelay && aid && nativeActivityLifecycleEvents.has(String(evt.type))
          ? readNativeActivityThreadId(presentationStorage, aid, sid)
          : undefined;
        if (!writeRemoteSseData(remoteReq, res, envelope) ||
            (threadId && !writeRemoteSseData(remoteReq, res, projectNativeActivity(envelope, sid, threadId)))) {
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
                owner.sessions.map(session => [session.sessionId, session.employeeId])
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
                const employeeId = sessions.get(envelope.sessionId);
                if (!employeeId || (envelope.employeeId !== undefined && envelope.employeeId !== employeeId))
                  return;
                if (
                  !envelope.event ||
                  typeof envelope.event !== 'object' ||
                  Array.isArray(envelope.event)
                )
                  return;
                globalSub?.(envelope.sessionId, employeeId, envelope.event as Record<string, unknown>);
              });
              subscription = { close, sessions };
              ownerSubscriptions.set(owner.pid, subscription);
            }
            // Retain known scopes through finalization: durable owner removal can
            // race the final SSE frame. Only an authenticated owner stream supplies it.
            for (const session of owner.sessions)
              subscription.sessions.set(session.sessionId, session.employeeId);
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
    }
  );

  /**
   * GET /chats/:sessionId/events/stream
   * SSE stream for session-specific events
   */
  const sessionEventsStreamHandler = createTypedHandler<'/chats/{sessionId}/events/stream', 'get'>(
    async (req, res) => {
      const { sessionId } = req.params;
      const explicitEmployeeId =
        typeof req.query.employeeId === 'string' ? req.query.employeeId.trim() : undefined;
      const remoteReq = req as RemoteAccessRequest;

      // Consolidated route authentication/scoping has already run. The provider may
      // still belong to a draining Electron process whose subscriptions are local.
      // Only this read stream follows that verified owner; new work stays active.
      if (sessionId && explicitEmployeeId && isHttpSessionEventRequest(req)) {
        const owner = await getSessionEventOwnerPorts(explicitEmployeeId, sessionId);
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
      if (!explicitEmployeeId) {
        writeRemoteSseData(remoteReq, res, {
          type: 'error',
          error: 'Agent ID is required',
        });
        res.end();
        return;
      }

      const cursor = typeof req.query.eventCursor === 'string' ? req.query.eventCursor : undefined;
      if (cursor && (cursor.length > 128 || !/^[a-zA-Z0-9:._-]+$/.test(cursor))) {
        writeRemoteSseData(remoteReq, res, { type: 'error', error: 'Invalid event cursor' }); res.end(); return;
      }
      let release = () => {}, releaseSnapshots: (() => void) | undefined;
      let keepAlive: ReturnType<typeof setInterval> | undefined;
      const lifecycle = createSessionEventsSseLifecycle<Record<string, unknown>>({
        isConnectionClosed: () => res.writableEnded || res.destroyed || req.aborted,
        writeEvent: event => writeRemoteSseData(remoteReq, res, event),
        writeComment: () => writeRemoteSseComment(remoteReq, res),
        cleanup: () => {
          const stopEvents = release; release = () => {}; stopEvents();
          const stopSnapshots = releaseSnapshots; releaseSnapshots = undefined; stopSnapshots?.();
          if (keepAlive) clearInterval(keepAlive);
          req.removeListener('close', disconnect); req.removeListener('aborted', disconnect); res.removeListener('close', disconnect);
        },
        closeResponse: () => { if (!res.writableEnded && !res.destroyed) res.end(); },
        onWriteFailure: (_error, failures) => console.warn('[SessionEventsStream] Write failed', { failures }),
        onFailureLimit: () => {},
      });
      const disconnect = () => lifecycle.disconnect();
      req.once('close', disconnect); req.once('aborted', disconnect); res.once('close', disconnect);
      writeRemoteSseComment(remoteReq, res, 'connected');
      lifecycle.writeEvent({ type: 'connected', sessionId,
        historyResetRequired: sessionEventReplayState(sessionId, cursor, explicitEmployeeId).resetRequired });
      release = subscribeSessionEvents(sessionId, event => { lifecycle.writeEvent(event); }, cursor, explicitEmployeeId).unsubscribe;
      if (lifecycle.isDisconnected()) { release(); return; }
      keepAlive = setInterval(() => lifecycle.writeKeepAlive(), 30000);
      const active = getActiveProviderInvocations().find(item => item.sessionId === sessionId && item.employeeId === explicitEmployeeId);
      if (active) lifecycle.writeEvent({ type: 'session_activity', sessionId, snapshot: active } satisfies SessionActivitySnapshotEvent);
      try {
        for (const stream of remoteCameraService.listStreams().filter(stream => stream.sessionId === sessionId && stream.status === 'pending')) {
          lifecycle.writeEvent({ type: 'remote_camera_request', sessionId, data: {
            streamId: stream.streamId, fps: stream.fps, width: stream.width, height: stream.height,
            label: stream.label, facingMode: stream.facingMode,
          } });
        }
        if (liveStreamStateService) {
          let receivedChange = false;
          const sendSnapshots = (snapshots: Record<string, any>) => {
            lifecycle.writeEvent({ type: 'live_stream_snapshot', sessionId, employeeId: explicitEmployeeId, snapshots });
          };
          // Subscribe before the read so a concurrent committed frame cannot fall into a gap.
          releaseSnapshots = liveStreamStateService.subscribe(explicitEmployeeId, sessionId, snapshots => {
            receivedChange = true;
            sendSnapshots(snapshots);
          });
          const initialSnapshots = await liveStreamStateService.loadStateWithFramesAsync(explicitEmployeeId, sessionId);
          if (!receivedChange) sendSnapshots(initialSnapshots);
        }
      } catch (error) {
        console.warn('[SessionEventsStream] Snapshot unavailable:', error instanceof Error ? error.message : 'Unknown error');
      }
      if (lifecycle.isDisconnected()) { const stopSnapshots = releaseSnapshots; releaseSnapshots = undefined; stopSnapshots?.(); }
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

      const employeeIdParam = req.query.employeeId?.trim();

      const resolvedEmployeeId = resolveEmployeeIdForSession(sessionId, employeeIdParam, storageManager);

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
        employeeId: resolvedEmployeeId,
        stopAudit: {
          routeToolOrigin: 'chat_stop_route',
          requestedTarget: {
            sessionId,
            employeeId: resolvedEmployeeId ?? null,
          },
          explicitUserActionSource,
        },
      });
      // Persist the task pause independently of in-memory provider ownership. Recovered
      // providers may be stopped below without killProcessBySessionId finding an entry.
      const stoppingUserEmail = (req as RemoteAccessRequest).remoteUser?.email?.trim();
      await withTaskLifecycleActor({ kind: 'user', label: 'User', userEmail: stoppingUserEmail }, () => taskService.applyChatSessionTaskLifecycleEvent(
        sessionId,
        'session_stopped',
        'Session stopped by user before completion.'
      ));
      const cancelledTools = employeeManagementService.cancelActiveToolExecutions(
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
        await employeeManagementService.rejectPendingApprovalsForSession(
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
        resolvedEmployeeId &&
        activeProvider?.provider === 'codex'
      ) {
        const { waitForCodexToolBoundary } =
          await import('../services/provider/codex-native-invocation');
        await waitForCodexToolBoundary(
          sessionId,
          2000
        );
      }
      // A concurrent new user message can supersede Stop even before its HTTP response.
      if (!isCurrentStop()) {
        res.json({ success: true, wasRunning: false, employeeId: resolvedEmployeeId ?? undefined });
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
        employeeId: resolvedEmployeeId ?? undefined,
      });

      setImmediate(async () => {
        await waitForExitPromise;
        if (!isCurrentStop()) return;
        const stopTimestamp = Date.now();
        const resolvedStopEmployeeId = resolvedEmployeeId ?? employeeIdParam ?? undefined;

        emitEventToSession(sessionId, {
          type: 'session_stop',
          status: killed ? 'stopped' : 'not_running',
          reason: killed ? 'cancelled' : 'not_running',
          timestamp: new Date(stopTimestamp).toISOString(),
          employeeId: resolvedStopEmployeeId ?? null,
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

  // Native voice operations are defined in runtime-api.openapi.yaml.

  // Update voice mode for a session
  const updateVoiceModeHandler = async (req: Request, res: Response) => {
    const sessionId = toTrimmedString(req.params.sessionId);
    const explicitEmployeeId =
      toTrimmedString(req.body?.employeeId) ??
      toTrimmedString(req.params.employeeId) ??
      toTrimmedString(req.query?.employeeId);
    const employeeId =
      explicitEmployeeId ??
      (sessionId ? resolveEmployeeIdForSession(sessionId, undefined, storageManager) : null);
    const { voiceMode } = req.body ?? {};

    if (!employeeId || !sessionId) {
      return res.status(400).json({ error: 'Missing employeeId or sessionId' });
    }

    if (typeof voiceMode !== 'boolean') {
      return res.status(400).json({ error: 'voiceMode must be a boolean' });
    }

    try {
      const sessionPath = storageManager.getFullFilePath([
        'agents',
        employeeId,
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
  const queuePendingUserMessageHandler = createPendingChatMessageHandler({
    decrypt: decryptRemoteAccessBodyIfNeeded,
    resolveEmployeeId: (sessionId, employeeId) => resolveEmployeeIdForSession(sessionId, employeeId, storageManager),
    resolveTaskAddress: async (address, employee, request, existing) => {
      if (customerGuestConsoleReceipt(request) || getRestrictedTeamRole(request)) return null;
      const { readSessionUserTurnTimestamps } = await import('@aglit-ai/runtime-api/node/conversations/session-timeline-log');
      if (existing && readSessionUserTurnTimestamps(getAgentSessionPath(storageManager, existing, address, { ensureParent: false })).length)
        return null;
      const task = existing ? await taskService.resolveTaskBySessionId(address) :
        await taskService.getTaskForLifecycle(address) ??
        (/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(address)
          ? await taskService.resolveTaskByTicketId(address.toUpperCase())
          : await taskService.resolveTaskBySessionId(address));
      const config = task?.sequence?.tool?.config;
      const owner = config?.employeeId;
      if (!task || task.delegatedExecution || task.reassignment || config?.toolId !== 'p1_chat' ||
          !owner || (employee && employee !== owner) || (existing && existing !== owner) ||
          (existing && task.chatSessionId !== address)) return null;
      return { taskId: task.id, employeeId: owner };
    },
    executeTool: (toolId, args, context) => {
      if (!toolsProviderService) throw new Error('Chat tools are unavailable');
      return toolsProviderService.executeTool(toolId, args, context);
    },
    continueTaskChat: async ({ employeeId, sessionId, message, clientMessageId, userMetadata }, request) => {
      const sessionPath = getAgentSessionPath(storageManager, employeeId, sessionId, { ensureParent: false });
      const config = readSessionConfig(sessionPath);
      const task = await taskService.resolveTaskBySessionId(sessionId);
      if (!task && !config?.taskId && !config?.taskRunId) return 'not_task';
      if (!task || !config || config.taskId && config.taskId !== task.id ||
        config.employeeId && config.employeeId !== employeeId ||
        customerGuestConsoleReceipt(request) || getRestrictedTeamRole(request) ||
        // A reply to a finished task reopens it: completed, cancelled and in-review tasks
        // always take follow-ups (continueTaskRun reactivates them). Only drafts never ran.
        task.status === 'draft') return 'unavailable';
      // Many task chats never recorded taskRunId in their session config. The durable store
      // knows which run owns this exact session; without one, continueTaskRun restores it.
      const runtime = container.resolve(DurableTaskRuntimeStore);
      const owns = (candidate: Awaited<ReturnType<typeof runtime.get>>) =>
        candidate && candidate.taskId === task.id && candidate.sessionId === sessionId ? candidate : null;
      const run = owns(typeof config.taskRunId === 'string' ? await runtime.get(config.taskRunId) : null) ??
        owns(await runtime.getActiveBySessionId(sessionId)) ??
        owns(await runtime.getResumableBySessionId(sessionId));
      const { TaskExecutionService, getConfiguredTaskEmployeeId } = await import('../services/task/task-execution-service');
      if (getConfiguredTaskEmployeeId(task) !== employeeId) return 'unavailable';
      let continued: Awaited<ReturnType<InstanceType<typeof TaskExecutionService>["continueTaskRun"]>>;
      try {
        continued = await container.resolve(TaskExecutionService).continueTaskRun(task, {
          ...(run ? { runId: run.id } : {}),
          sessionId,
          message,
          clientMessageId,
          userMetadata,
        });
      } catch (error) {
        // During or after a hand-off the message is saved and held; it is delivered to the
        // receiving chat when the hand-off completes (or here if it is abandoned).
        if ((error as { code?: string } | null)?.code !== 'follow_up_not_delivered') throw error;
        try {
          assertSessionNotReassigning(storageManager.userDataPath, sessionPath);
        } catch (handoff) {
          if ((handoff as { code?: string } | null)?.code === 'task_reassigned') return 'queued';
        }
        throw error;
      }
      if (!continued) return 'unavailable';
      return ['provider_started', 'question_released', 'question_answered'].includes(continued.delivery)
        ? 'resumed'
        : 'queued';
    },
    resumePausedSession,
  });

  const providerStreamAliasHandler = async (req: Request, res: Response) => {
    const remoteReq = req as RemoteAccessRequest;
    if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
      return;
    }

    const employeeIdQuery = req.query?.employeeId;
    const queryEmployeeId = Array.isArray(employeeIdQuery) ? employeeIdQuery[0] : employeeIdQuery;
    const bodyEmployeeId =
      req.body && typeof req.body.employeeId === 'string' && req.body.employeeId.trim().length > 0
        ? req.body.employeeId
        : null;
    const middlewareEmployeeId =
      typeof remoteReq.employeeId === 'string' && remoteReq.employeeId.trim().length > 0
        ? remoteReq.employeeId
        : null;
    const employeeId = bodyEmployeeId ?? middlewareEmployeeId ?? queryEmployeeId;
    if (!employeeId || typeof employeeId !== 'string' || !employeeId.trim()) {
      res.status(400).json({ error: 'employeeId is required' });
      return;
    }
    const normalizedEmployeeId = employeeId.trim();
    if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
      req.body.employeeId = normalizedEmployeeId;
    }

    const acceptHeaderRaw = req.headers.accept;
    const acceptHeader = typeof acceptHeaderRaw === 'string' ? acceptHeaderRaw : '';
    const wantsSse = acceptHeader.toLowerCase().includes('text/event-stream');
    const sessionIdFromBody =
      req.body && typeof req.body.sessionId === 'string' && req.body.sessionId.trim().length > 0
        ? req.body.sessionId.trim()
        : null;

    const role = getRestrictedTeamRole(req);
    if (role) {
      const email = getVerifiedRemoteWorkerEmail(req);
      const message = toTrimmedString(req.body?.message) ?? toTrimmedString(req.body?.query);
      const messageId = toTrimmedString(req.body?.queuedMessageId);
      if (role !== 'delegator' || !email || !sessionIdFromBody ||
          !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(sessionIdFromBody) ||
          !/^[A-Za-z0-9_-]+$/.test(normalizedEmployeeId) || !message || message.length > 65536 ||
          !messageId || messageId.length > 256 ||
          Object.keys(req.body).some(key => !['employeeId', 'sessionId', 'message', 'query', 'queuedMessageId'].includes(key)))
        return res.status(403).json({ error: 'Delegators can send one opening text message in a new chat.' });
      const sessionPath = storageManager.getFullFilePath(['agents', normalizedEmployeeId, 'sessions', sessionIdFromBody]);
      const config = readSessionConfig(sessionPath) as { delegatedChatStarter?: string } | null;
      if (config?.delegatedChatStarter !== email)
        return res.status(403).json({ error: 'This chat was not opened by the current delegator.' });
      const claim = await claimDelegatedFirstMessage(sessionPath, email, messageId, message);
      if (claim === 'denied') return res.status(403).json({ error: 'This chat already has an opening message.' });
      if (claim === 'duplicate') return res.json({ success: true, sessionId: sessionIdFromBody });
      req.body = { employeeId: normalizedEmployeeId, sessionId: sessionIdFromBody, query: message, queuedMessageId: messageId };
    }

    req.params.employeeId = normalizedEmployeeId;
    if (typeof req.body.query !== 'string' && typeof req.body.message === 'string')
      req.body.query = req.body.message;
    if (!wantsSse && sessionIdFromBody) {
      // Authentication and scope were already admitted on this exact request.
      // Session subscribers receive the live events; this response only acknowledges send.
      const output = BaseRouter.createStaticMockResponse(null, false);
      const fail = () => emitEventToSession(sessionIdFromBody, {
        type: 'session_stop', status: 'error', reason: 'error',
        sessionId: sessionIdFromBody, employeeId: normalizedEmployeeId,
        timestamp: new Date().toISOString(),
      });
      const write = output.write;
      output.write = (chunk: string) => {
        // Normal events already go to subscribers. Early startup errors must too.
        const data = chunk.trim();
        if (data.startsWith('data: ')) {
          try {
            const event = JSON.parse(data.slice(6));
            if (event.type === 'error') {
              emitEventToSession(sessionIdFromBody, { ...event, sessionId: sessionIdFromBody, employeeId: normalizedEmployeeId });
              fail();
            }
          } catch { /* Preserve the provider's original stream writer. */ }
        }
        return write(chunk);
      };
      res.json({ success: true, sessionId: sessionIdFromBody });
      void executeInvocationHandler(req as any, output).then(() => {
        if (output.getStatusCode() >= 400) fail();
      }).catch(error => {
        console.error('[ChatsRouter] Could not start turn:', error);
        fail();
      });
      return;
    }

    applyRemoteSseHeaders(remoteReq, res);
    wrapRemoteSseWrite(remoteReq, res);
    req.params.employeeId = normalizedEmployeeId;
    await executeInvocationHandler(req as any, res as any);
  };

  // Register all routes
  // ===========================================
  // NOTE: Most chat operations are now via p1_system_chat tool.
  // Native voice offer/stop routes are scoped to the canonical chat.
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

      const localScope = customerGuestConsoleReceipt(req);
      await localScope?.assertCurrent();
      const authenticatedRequest = req as RemoteAccessRequest;
      const employeeId = localScope?.employeeId ?? authenticatedRequest.employeeId ??
        (await employeeManagementService.getInstalledEmployee()).id;
      await assertNativeHistoryRequestAccess(req, storageManager, { employeeId });
      const searchService = container.resolve(ConversationSearchService);
      const results = await searchService.searchForAgent(query, limit, employeeId);
      console.log('🔍 [ChatsRouter] Search results:', results.length);

      res.json({
        success: true,
        results: results.map(r => ({
          sessionId: r.sessionId,
          employeeId: r.employeeId,
          agentName: r.agentName,
          ticketId: r.ticketId,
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
    const cancellation = new AbortController();
    const abort = () => cancellation.abort();
    req.once?.('aborted', abort);
    res.once?.('close', abort);
    try {
      const limitParam = req.query.limit;
      const parsedLimit = typeof limitParam === 'string' ? parseInt(limitParam, 10) : NaN;
      const limit =
        Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 100) : 20;
      const offsetParam = req.query.offset;
      const parsedOffset = typeof offsetParam === 'string' ? parseInt(offsetParam, 10) : NaN;
      const offset = Number.isFinite(parsedOffset) && parsedOffset > 0 ? parsedOffset : 0;
      const localScope = customerGuestConsoleReceipt(req);
      await localScope?.assertCurrent();
      // An omitted UI filter still selects only the independently enrolled guest.
      // Explicit foreign filters are rejected by native admission before this handler.
      const employeeId = localScope?.employeeId ?? (
        typeof req.query.employeeId === 'string' && req.query.employeeId.trim().length > 0
          ? req.query.employeeId.trim()
          : undefined);
      const authenticatedRequest = req as RemoteAccessRequest;
      const nativeEmployeeId = localScope?.employeeId ?? authenticatedRequest.employeeId ?? employeeId ??
        (await employeeManagementService.getInstalledEmployee()).id;
      if (!nativeEmployeeId) throw new NativeHistoryAccessError('The installed employee is unavailable for native history');
      await assertNativeHistoryRequestAccess(req, storageManager, { employeeId: nativeEmployeeId });
      const { beforeActivity, beforeId } = req.query;
      let before: { activity: number; id: string } | undefined;
      if (beforeActivity !== undefined || beforeId !== undefined) {
        const activity = typeof beforeActivity === 'string' ? Date.parse(beforeActivity) : NaN;
        if (offset !== 0 || !Number.isSafeInteger(activity) ||
            typeof beforeId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(beforeId)) {
          res.status(400).json({ success: false, error: 'Invalid recent chat page boundary' });
          return;
        }
        before = { activity, id: beforeId };
      }
      const result = await listNativeEmployeeConversations(storageManager, nativeEmployeeId, {
        limit, offset, before, signal: cancellation.signal, allowPartial: true,
        ...(localScope ? { canReadSession: (sessionId: string, employeeId: string) => localScope.canReadSession(sessionId, employeeId) } : {}),
      });

      await Promise.all(result.conversations.map(async conversation => {
        const context = conversation.sessionContext;
        if (!context) return;
        const sourceId = context.nativeSelected === true &&
          typeof context.nativeSourceSessionId === 'string'
          ? context.nativeSourceSessionId
          : conversation.id;
        if (localScope && !localScope.canReadSession(sourceId, nativeEmployeeId)) return;
        // Only the selected delivery thread inherits the signed chat's audience.
        if (context.nativeSelected === true && typeof context.nativeSourceSessionId === 'string') {
          const sessionConfig = readSessionConfig(getAgentSessionPath(storageManager, nativeEmployeeId, sourceId, { ensureParent: false }));
          const squad = await desktopTeamExtension()?.loadCurrentSquadRoster({
            userDataPath: storageManager.userDataPath, sessionId: sourceId, sessionConfig,
          });
          if (squad?.length) conversation.sessionContext = { ...context, squadParticipantEmails: squad };
        }
        // Router HMR can precede the next shared history-service generation.
        const preview = await chatHistoryService.readNativeRecentSavedPreview?.(
          nativeEmployeeId, conversation.id, sourceId
        );
        if (preview) conversation.sessionContext.recentPreviewFramePath = preview;
      }));

      const employee = await employeeManagementService.getAgent(nativeEmployeeId, { skipProviderHydration: true });
      if (employee?.name) for (const conversation of result.conversations) conversation.agentName = employee.name;
      const durableRuns = await container.resolve(DurableTaskRuntimeStore).list(500);
      const activeSessionMap = buildActiveSessionStateMap(
        getActiveProviderInvocations(),
        durableRuns
      );
      for (const conversation of result.conversations) {
        const sourceId = conversation.sessionContext?.nativeSourceSessionId;
        if (conversation.sessionContext?.nativeSelected && typeof sourceId === 'string' && activeSessionMap.has(sourceId))
          activeSessionMap.set(conversation.id, activeSessionMap.get(sourceId)!);
      }
      const summaries: RecentConversationSummaryPayload[] = serializeRecentConversationSummaries(
        await withLatestTurnFailures(result.conversations),
        activeSessionMap
      );

      await localScope?.assertCurrent();
      res.json({
        success: true,
        messageAcceptanceVersion: 1,
        historySource: 'codex',
        historyPagination: 'keyset-v1',
        summaries,
        totalCount: result.totalCount,
        totalCountExact: result.totalCountExact,
        ...(result.partial ? { partial: true } : {}),
        defaultSummaries: serializeRecentConversationSummaries([], activeSessionMap).filter(entry=>!localScope||localScope.canReadSession(entry.id,entry.employeeId)),
        lastScanTime: result.lastScanTime?.toISOString(),
        hasMore: result.hasMore,
      });
    } catch (error: any) {
      if (req.aborted || res.destroyed || res.writableEnded) return;
      console.error('❌ [ChatsRouter] Failed to list chats:', error);
      res.status(error?.status === 403 ? 403 : 500).json({
        success: false,
        summaries: [],
        totalCount: 0,
        hasMore: false,
        error: error?.message || 'Failed to list chats',
      });
    } finally {
      req.removeListener?.('aborted', abort);
      res.removeListener?.('close', abort);
    }
  };

  const getChatHandler = async (req: Request, res: Response) => {
    const startedAtMs = Date.now();
    try {
      // Nested remote routers match URL params after surface admission. Resolve
      // the native pointer here too, before looking up its Aglit metadata alias.
      await normalizeNativeHistorySelectors(req, storageManager, (req as RemoteAccessRequest).employeeId, 'getChat');
      projectNativeHistoryResponse(req, res);
      const sessionId = req.params.sessionId?.trim();
      if (!sessionId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId is required',
        });
      }

      const explicitEmployeeId =
        typeof req.query.employeeId === 'string' && req.query.employeeId.trim().length > 0
          ? req.query.employeeId.trim()
          : undefined;

      const handoffQuery = [req.query.handoffDeviceId, req.query.handoffEmployeeId, req.query.handoffSessionId];
      if (handoffQuery.some(value => value !== undefined)) {
        // Team-wide hand-off view: this computer holds an earlier hop of the task and reads
        // a later hop for a viewer who reached this computer but not the holder.
        const remote = req as RemoteAccessRequest;
        const viewerEmail = remote.remoteUser?.email?.trim().toLowerCase();
        if (!handoffQuery.every(value => typeof value === 'string' && value.trim()) || !explicitEmployeeId)
          return res.status(400).json({ success: false, error: 'Complete hand-off target and employee required' });
        if (getAuthenticatedRemoteChannel(req)?.kind !== 'viewer' || !viewerEmail || getRestrictedTeamRole(req))
          return res.status(403).json({ success: false, code: 'handoff_viewer_required', error: 'An authenticated viewer is required' });
        const abort = new AbortController();
        const close = () => { if (!res.writableEnded) abort.abort(); };
        res.once?.('close', close);
        try {
          const [deviceId, employeeId, targetSessionId] = handoffQuery as string[];
          const relayed = await relayHandoffChatRead(storageManager, {
            viewerEmail,
            via: { employeeId: explicitEmployeeId, sessionId },
            target: { deviceId, employeeId, sessionId: targetSessionId },
            read: readHandoffChatQuery(req.query as Record<string, unknown>),
            signal: abort.signal,
          });
          res.setHeader('Cache-Control', 'no-store');
          return res.status(relayed.status).json(relayed.body);
        } finally {
          res.off?.('close', close);
        }
      }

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

      const nativeScope = customerGuestConsoleReceipt(req);
      const selectedNative = nativeHistoryRequestBinding(req, sessionId);
      const ownsDelivery = !selectedNative || isNativeHistoryDeliveryTarget(selectedNative.scope, selectedNative.binding);
      const includeMessages = parseBooleanQuery('includeMessages', true);
      const includeToolExecutions = parseBooleanQuery('includeToolExecutions', true);
      const includeFullToolData = parseBooleanQuery('includeFullToolData', false);
      const compactHistory = !includeFullToolData && parseBooleanQuery('compactHistory', false);
      const messageOffset = parsePositiveIntQuery('messageOffset') ?? 0;
      const toolExecutionOffset = parsePositiveIntQuery('toolExecutionOffset') ?? 0;
      const messageCursor = typeof req.query.messageCursor === 'string' ? req.query.messageCursor : undefined;
      const historyHandoffId = req.query.historyHandoffId;
      if (historyHandoffId !== undefined &&
          (typeof historyHandoffId !== 'string' || !/^[0-9a-f-]{36}$/i.test(historyHandoffId))) {
        return res.status(400).json({ success: false, error: 'Invalid history handoff identity' });
      }
      const initialCompactHistory = compactHistory && !messageCursor &&
        messageOffset === 0 && toolExecutionOffset === 0;
      const historyReadOptions =
        {
          allowOwnedEmptySession: Boolean(selectedNative) || nativeScope?.canReadSession(
            sessionId, explicitEmployeeId ?? nativeScope.employeeId
          ) === true,
          includeMessages: includeMessages && (!selectedNative || (!messageCursor && ownsDelivery)),
          includeToolExecutions,
          includeFullToolData,
          compactHistory,
          messageLimit: parsePositiveIntQuery('messageLimit') ?? 100,
          messageOffset,
          toolExecutionLimit: parsePositiveIntQuery('toolExecutionLimit') ?? 100,
          toolExecutionOffset,
        };
      // Identical concurrent loads share one read within the device-wide budget.
      const admittedRead = await admitChatRead(
        JSON.stringify([sessionId, explicitEmployeeId ?? null, historyReadOptions]),
        () => chatHistoryService.getConversationById(
          sessionId,
          explicitEmployeeId,
          historyReadOptions,
          `${sessionId.slice(0, 8)}-${startedAtMs}`
        )
      ).catch((error: unknown) => {
        if (error instanceof ChatReadBusyError) return error;
        throw error;
      });
      if (admittedRead instanceof ChatReadBusyError) {
        res.setHeader('Retry-After', '1');
        return res.status(503).json({ success: false, error: admittedRead.message });
      }
      let conversation = admittedRead;

      if (!conversation) {
        return res.status(404).json({
          success: false,
          error: 'Conversation not found',
        });
      }

      const deliverySessionId = selectedNative?.scope.sourceSessionId ?? sessionId;
      const sessionPath = selectedNative?.scope.sessionPath ?? conversation.sessionPath;
      const taskId = conversation.taskId ?? conversation.sessionContext?.taskId;
      const reassignment = ownsDelivery && typeof taskId === 'string'
        ? await import('../services/devices/task-reassignment-state') : null;
      const handoff = reassignment && typeof taskId === 'string'
        ? reassignment.readCompletedSessionHandoff(storageManager.userDataPath, taskId, {
          sessionId: deliverySessionId,
          employeeId: conversation.employeeId,
          deviceId: selectedNative?.scope.originalDeviceId ?? conversation.sessionContext?.deviceId ?? '',
        }) : null;
      if (historyHandoffId !== undefined && handoff?.requestId !== historyHandoffId) {
        return res.status(404).json({ success: false, error: 'Historical chat not found' });
      }
      const target = historyHandoffId === undefined ? handoff?.destination : undefined;
      if (target) {
        return sendTimedChatDetailResponse(res, sessionId, startedAtMs, {
          ...conversation,
          messages: [],
          toolExecutions: [],
          sessionContext: { ...conversation.sessionContext, reassignmentTarget: {
            ...target, ...(handoff?.destinationName ? { name: handoff.destinationName } : {}) } },
        });
      }
      const activity = reassignment && typeof sessionPath === 'string'
        ? reassignment.readTaskReassignmentConfig(sessionPath) : null;
      // A receiver's local journal contains only entries delivered to this session.
      // The imported native thread is a continuation source for Codex and includes a
      // copy of the earlier transcript. Read that transcript from its delivery owner.
      const receivedHandoff = activity?.origin?.requestId === deliverySessionId ||
        activity?.history.some(entry => entry.destination.sessionId === deliverySessionId);
      if (!receivedHandoff) {
        conversation = await hydrateNativeConversation(storageManager, conversation, selectedNative, {
          includeMessages,
          compactHistory: initialCompactHistory,
          messageLimit: parsePositiveIntQuery('messageLimit') ?? 100,
          messageOffset,
          messageCursor,
        });
      }
      if (!conversation) {
        return res.status(404).json({ success: false, error: 'Conversation not found' });
      }
      if (reassignment && activity && typeof taskId === 'string') {
        const isLegacyReceiver = activity.history.length === 0 && receivedHandoff;
        const destinationTask = isLegacyReceiver ? await taskService.getTaskForLifecycle(taskId) : undefined;
        const history = reassignment.getTaskReassignmentHistory(activity, {
          deviceId: conversation.sessionContext?.deviceId ?? '',
          employeeId: conversation.employeeId, sessionId: deliverySessionId,
          name: conversation.agentName || undefined,
        }, destinationTask?.chatSessionId === deliverySessionId ? destinationTask.createdAt : undefined);
        if (history.length) {
          conversation.sessionContext = {
            ...conversation.sessionContext,
            taskReassignmentHistory: history,
          };
        }
      }
      if (ownsDelivery && sessionPath) {
        const config = readSessionConfig(sessionPath);
        if (config) {
          const squad = await desktopTeamExtension()?.loadCurrentSquadRoster({
            userDataPath: storageManager.userDataPath, sessionId: deliverySessionId, sessionConfig: config,
          });
          const directory = config.workingDirectorySource === 'user' || config.syncedProject || config.reassignedProject
            ? toTrimmedString(config.workingDirectory) ?? toTrimmedString(config.project)
            : undefined;
          conversation = {
            ...conversation,
            sessionContext: {
              ...conversation.sessionContext,
              ...(squad?.length ? { squadParticipantEmails: squad } : {}),
              projectFolderName: directory ? path.basename(directory) || null : null,
              projectSurface: directory ? await readProjectSurface(directory) : null,
            },
          };
        }
      }
      if (typeof historyHandoffId === 'string') {
        conversation.sessionContext = { ...conversation.sessionContext, historyHandoffId };
      }
      if (initialCompactHistory && includeMessages && includeToolExecutions) {
        conversation.sessionContext = { ...conversation.sessionContext, compactHistory: true };
      }
      if (ownsDelivery) {
        const [usage, [enriched]] = await Promise.all([
          readModelUsage({ sessionId: deliverySessionId, employeeId: conversation.employeeId }),
          withLatestTurnFailures([conversation]),
        ]);
        conversation = enriched;
        // Every read states whether the chat is running, as the chat list does. A read
        // that omitted it left `aglit chats get` for another computer's chat, and any
        // chat past the newest 100, reporting the status as unknown.
        const run = await container.resolve(DurableTaskRuntimeStore).getActiveBySessionId(deliverySessionId);
        const active = buildActiveSessionStateMap(getActiveProviderInvocations(), run ? [run] : []);
        const state = serializeRecentConversationSummary(conversation, active.get(deliverySessionId));
        conversation.sessionContext = (conversation.sessionContext as Record<string, unknown> | undefined)?.latestTurnFailed === true
          ? { ...conversation.sessionContext, ...state.sessionContext }
          : { ...conversation.sessionContext, ...{ executionStatus: state.executionStatus } };
        if (parseBooleanQuery('includeTodos', false) && !messageCursor && !messageOffset && !historyHandoffId) {
          const checklist = await chatChecklist(sessionTodoService, conversation.employeeId, deliverySessionId);
          conversation.sessionContext = { ...conversation.sessionContext, ...{ checklist, blockingReason: state.blockingReason } };
        }
        if (usage) conversation.sessionContext = { ...conversation.sessionContext, usage };
      }
      return sendTimedChatDetailResponse(
        res, sessionId, startedAtMs,
        compactHistory ? projectCompactChatHistory(conversation) : conversation
      );
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to get chat:', error);
      return res.status(error?.status === 403 ? 403 : 500).json({
        success: false,
        error: error?.message || 'Failed to get chat',
      });
    }
  };

  // Peer hand-off reads run this computer's own chat read, so a relayed view gets exactly
  // what a directly paired viewer would (forwarding, history receipts, compact history).
  registerHandoffChatReader(({ sessionId, employeeId, read }) => new Promise(resolve => {
    let statusCode = 200;
    const response = {
      statusCode,
      status(code: number) { statusCode = code; response.statusCode = code; return response; },
      json(body: unknown) { resolve({ status: statusCode, body }); return response; },
      setHeader() { return response; },
      append() { return response; },
      write() { return true; },
    };
    const request = { method: 'GET', params: { sessionId }, query: { ...read, employeeId }, headers: {}, body: undefined,
      get: () => undefined, header: () => undefined };
    void getChatHandler(request as unknown as Request, response as unknown as Response)
      .catch(() => resolve({ status: 500, body: { success: false, error: 'Chat read failed' } }));
  }));

  const initSessionHandler = async (req: Request, res: Response) => {
    const role = getRestrictedTeamRole(req);
    const delegator = role === 'delegator' ? getVerifiedRemoteWorkerEmail(req) : null;
    if (role && (!delegator || req.body?.prepareVoice || req.body?.forkSessionId ||
        req.body?.projectOncallId || req.body?.deviceOncall || req.query.squadTeamId !== undefined))
      return res.status(403).json({ error: 'Delegators can start a new text chat.' });
    const employeeIdQuery = req.query?.employeeId;
    const bodyEmployeeId = toTrimmedString(req.body?.employeeId);
    const queryEmployeeId = toTrimmedString(
      Array.isArray(employeeIdQuery) ? employeeIdQuery[0] : employeeIdQuery
    );
    const explicitEmployeeId = bodyEmployeeId ?? queryEmployeeId;
    const normalizedEmployeeId = await resolveInitSessionEmployeeId(employeeManagementService, explicitEmployeeId);
    console.log('[ChatsRouter] initSession', {
      explicitEmployeeId: explicitEmployeeId ?? null,
      normalizedEmployeeId: normalizedEmployeeId ?? null,
      path: req.path,
      originalUrl: req.originalUrl,
      query: req.query,
      body: req.body,
    });
    if (!normalizedEmployeeId) {
      return res.status(400).json({ error: 'An assigned agent is required' });
    }
    const {
      provider,
      model,
      context,
      userInitiated,
      remotelyInitiated,
      focus,
      autoApproveTools,
      workingDirectory,
      projectOncallId,
    } = req.body ?? {};
    const deviceOncall = req.body?.deviceOncall === true;
    const oncall = deviceOncall || projectOncallId !== undefined;
    if (deviceOncall && (projectOncallId !== undefined || req.body?.forkSessionId)) {
      return res.status(400).json({ error: 'Select one Oncall target.' });
    }
    const focusRequested = parseSessionFocusFlag(focus);
    const authenticatedRemoteAuth = readAuthenticatedInitRemoteAuth(req);
    const squadCreationScope = readVerifiedSquadCreationScope(req);
    if (squadCreationScope === null || (squadCreationScope && oncall)) {
      return res.status(403).json({ error: 'Squad creation scope was not verified for this chat.' });
    }
    if (oncall && (userInitiated !== true || (
      (req.headers[REMOTE_ACCESS_REQUEST_HEADER] === '1' || (req.originalUrl ?? req.url)?.includes('/remote-access/')) && !authenticatedRemoteAuth?.userEmail
    ))) {
      return res.status(403).json({ error: 'An authenticated owner must open the Oncall chat.' });
    }
    let hints: ReturnType<typeof parseSessionHints>;
    try {
      hints = parseSessionHints(req.body?.hints);
      if (hints && (delegator || oncall)) throw Error('Hints require an ordinary new chat.');
    } catch (error) {
      return res.status(400).json({error:(error as Error).message});
    }
    const replayKey = oncall ? null : initSessionReplayKey(
      req.body?.clientRequestId, authenticatedRemoteAuth?.userEmail ?? '', normalizedEmployeeId,
      squadCreationScope && JSON.stringify([squadCreationScope.companyId, squadCreationScope.teamId, squadCreationScope.ownerUserId])
    );
    const replay = replayKey ? initSessionReplays.get(replayKey) : undefined;
    if (replay && replay.expiresAt > Date.now()) {
      const previous = await replay.outcome.catch(() => null);
      if (previous && previous.status >= 200 && previous.status < 300) {
        return res.status(previous.status).json(previous.body);
      }
    }
    const pending = initializeAgentSession(
      {
        employeeId: normalizedEmployeeId,
        provider: delegator ? undefined : provider,
        model: delegator ? undefined : model,
        reasoningEffort: delegator || oncall ? undefined : req.body?.reasoningEffort,
        context: delegator ? undefined : context,
        userInitiated: delegator ? true : userInitiated,
        remotelyInitiated: delegator ? true : remotelyInitiated,
        autoApproveTools: delegator ? false : autoApproveTools,
        workingDirectory: delegator ? undefined : workingDirectory,
        projectOncallId,
        deviceOncall,
        remoteAuth: authenticatedRemoteAuth,
        squadCreationScope,
        ...(delegator ? { delegatedChatStarter: delegator } : {}),
      },
      {
        employeeManagementService,
        systemSettingsService,
        storageManager,

        pendingUserMessageService,

        taskService,
      }
    ).then(async outcome => {
      if (!hints || outcome.status < 200 || outcome.status >= 300) return outcome;
      const id = outcome.body?.sessionId;
      if (typeof id !== 'string' || !id) throw Error('Missing chat for hints.');
      await installSessionHints(getAgentSessionPath(storageManager, normalizedEmployeeId, id, {ensureDirectory:true}), hints);
      return {...outcome, body:{...outcome.body, hints}};
    });
    if (replayKey) rememberInitSession(replayKey, pending);
    const result = await pending;

    if (
      result.status >= 200 &&
      result.status < 300 &&
      result.body &&
      typeof result.body.sessionId === 'string' &&
      result.body.sessionId.trim().length > 0
    ) {
      if (req.body?.prepareVoice === true && userInitiated === true) {
        prepareInitializedNativeVoice(req, storageManager, result.body.sessionId, normalizedEmployeeId);
      }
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
              employeeId: normalizedEmployeeId,
              sessionId: result.body.sessionId.trim(),
              focusRequested,
            });
      if (focusRequested && !focusResult.opened) {
        console.warn('⚠️ [ChatsRouter] Requested session focus but deep link open failed:', {
          employeeId: normalizedEmployeeId,
          sessionId: result.body.sessionId.trim(),
          deepLinkUrl: focusResult.deepLinkUrl,
          error: focusResult.error ?? 'unknown',
        });
      }
    }

    res.status(result.status).json(result.body);
  };

  const readOversight = async (scope: NonNullable<RemoteAccessRequest['authorizedApprovalOversight']>) => {
      await toolApprovalService.ensureStorageLoaded();
      const conversation = await chatHistoryService.getConversationById(scope.sessionId, scope.employeeId, {
        includeMessages: false, includeToolExecutions: false, includeFullToolData: false,
      });
      if (!conversation || conversation.employeeId !== scope.employeeId) throw new Error('Original chat unavailable');
      const taskId = conversation.taskId || (conversation.sessionContext as { taskId?: string })?.taskId;
      const executable = taskId ? await taskService.getTask(taskId) : null;
      // Conflicting saved chat settings can prevent execution while a request
      // still exists. Show it on the original chat only, always on hold.
      const task = executable ?? (taskId ? await taskService.getTaskForLifecycle(taskId) : null);
      if (task && !executable && (task.id !== taskId || task.chatSessionId !== scope.sessionId ||
          task.reassignment || task.delegatedExecution?.role === 'manager')) {
        throw new Error('Original task binding unavailable');
      }
      if (taskId && !task) throw new Error('Original task unavailable');
      if (task && getTaskDefinitionEmployeeId(task) !== scope.employeeId) throw new Error('Original task owner changed');
      const entries = toolApprovalService.listPendingApprovalsForSession(scope.sessionId)
        .filter(entry => entry.employeeId === scope.employeeId);
      const lastActivity = new Date(conversation.lastActivity);
      const hold = wasSessionUserCancelled(scope.sessionId) || !!(task && (!executable || task.status !== 'active'));
      const awaitingReplyAt = !hold && conversation.sessionContext?.awaitingUserMessage === true &&
        Number.isFinite(lastActivity.getTime()) ? lastActivity.toISOString() : undefined;
      return {
        awaitingReplyAt,
        context: {
          employeeId: scope.employeeId, sessionId: scope.sessionId, deviceId: scope.deviceId,
          chatPath: buildEmployeeChatPath(scope.employeeId, scope),
          ...(task ? { taskId: task.id, ...(task.ticketId ? { ticketId: task.ticketId } : {}), taskName: task.name } : {}),
        },
        actions: entries.map(entry => ({
          id: entry.id, type: entry.pausedType === 'manual' ? 'manual' as const : 'tool' as const,
          executionDisconnected: entry.pausedType !== 'manual' && !toolApprovalService.hasExecutionOwner(entry.id),
          status: entry.status, employeeId: entry.employeeId, sessionId: entry.sessionId,
          createdAt: new Date(entry.requestedAt), message: entry.message,
          riskScore: entry.riskScore,
          approvalRequest: typeof entry.arguments.x_aglit_ai_tool_reason === 'string'
            ? entry.arguments.x_aglit_ai_tool_reason : entry.approvalRequest,
          tool: { name: entry.toolName, presentation: entry.presentation,
            arguments: { action: entry.arguments.action } },
        })),
        hold,
      };
    };
  const oversight = createApprovalOversightHandlers({
    read: readOversight,
    recorded: async (scope, id) => {
      const decision = toolApprovalService.readRecordedDecision(id, scope.sessionId, scope.employeeId);
      return decision ? `Already ${decision.status}.` : undefined;
    },
    audit: async (scope, id, action) => {
      await chatHistoryService.logUserMessage(scope.sessionId, scope.employeeId, {
        content: `Requested ${action} for pending tool.`, timestamp: new Date(),
        metadata: { source: 'approval_oversight_decision', toolExecutionId: id,
          author: { kind: 'user', id: scope.actorEmail, displayName: scope.actorEmail },
          decision: action, actorEmail: scope.actorEmail,
          deviceId: scope.deviceId },
      });
    },
    confirm: async (scope, id, action) => {
      if (action === 'reject') return true;
      const entry = toolApprovalService.getPendingApproval(id);
      if (!entry || entry.employeeId !== scope.employeeId || entry.sessionId !== scope.sessionId) return false;
      const result = await requireBiometricToolApproval({
        cacheKey: `${scope.sessionId}:${id}`, cacheTtlMs: 0,
        reason: entry.approvalRequest || `Approve ${entry.presentation.displayName}`,
        systemSettingsService,
      });
      return result.success;
    },
    decide: async (scope, id, action, reason) => {
      const decisionGuard = async () => {
        const snapshot = await readOversight(scope);
        const original = toolApprovalService.getPendingApproval(id);
        if (await approvalOversightDecisionBlock(scope, snapshot) ||
            wasSessionUserCancelled(scope.sessionId) || !original ||
            original.employeeId !== scope.employeeId || original.sessionId !== scope.sessionId ||
            original.pausedType === 'manual') throw new Error('Original decision is held or denied');
      };
      // Reuse the original authoritative native resolver. No fallback arguments,
      // manual action, skipTouchId, autoapproval or blanket endpoint is provided.
      const entry = toolApprovalService.getPendingApproval(id);
      if (!entry || entry.employeeId !== scope.employeeId || entry.sessionId !== scope.sessionId ||
          entry.pausedType === 'manual' || wasSessionUserCancelled(scope.sessionId)) return false;
      if (action === 'approve') {
        const result = await employeeManagementService.approvePendingTool(scope.employeeId, id, undefined, undefined, decisionGuard);
        if (result.isError) return false;
      } else {
        await employeeManagementService.rejectPendingTool(scope.employeeId, id, reason || 'Rejected from approval oversight.', { decisionGuard });
      }
      return !toolApprovalService.getPendingApproval(id);
    },
  });

  const chatStarPreferences = createChatStarPreferencesHandler(storageManager);
  baseRouter.registerRoutes([
    { path: '/star-preferences', method: 'GET', handler: chatStarPreferences },
    { path: '/star-preferences', method: 'PUT', handler: chatStarPreferences },
    {
      path: '/:sessionId/notification-presentation/:eventId',
      method: 'GET',
      handler: async (req, res) => {
        const authorized = (req as RemoteAccessRequest).authorizedSessionEventScope;
        if (!authorized?.canAccessAttention) {
          return res.status(403).json({ error: 'Authenticated viewer scope required' });
        }
        const { deviceId, employeeId } = req.query;
        const { sessionId, eventId } = req.params;
        if (Object.keys(req.query).some(key => key !== 'deviceId' && key !== 'employeeId') ||
            deviceId !== authorized.deviceId || typeof employeeId !== 'string' ||
            ![employeeId, sessionId, eventId].every(id => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id))) {
          return res.status(400).json({ error: 'Invalid notification scope' });
        }
        res.setHeader('Cache-Control', 'no-store');
        const result = await findNotificationPresentation({ deviceId, employeeId, sessionId, eventId },
          recipientEmails => authorized.canAccessAttention!({ employeeId, sessionId, recipientEmails }), storageManager);
        return result ? res.json(result) : res.status(404).json({ error: 'Notification details unavailable' });
      },
    },
    { path: '/:sessionId/approval-oversight', method: 'GET', handler: oversight.inventory },
    { path: '/:sessionId/approval-oversight/decision', method: 'POST', handler: oversight.decision },
    {
      path: '/init',
      method: 'POST',
      handler: initSessionHandler,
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
      path: '/:sessionId/follow-up-suggestions/displayed',
      method: 'POST',
      handler: async (req, res) => {
        const { sessionId } = req.params;
        const { employeeId, revision } = req.body ?? {};
        if (typeof employeeId !== 'string' || typeof revision !== 'string' ||
            !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(employeeId) ||
            !/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(sessionId) ||
            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(revision)) {
          return res.status(400).json({ error: 'Invalid suggestion acknowledgement' });
        }
        const native = customerGuestConsoleReceipt(req);
        const remote = (req as RemoteAccessRequest).authorizedSessionEventScope;
        const { getLocalSessionDeviceId } = await import('@aglit-ai/runtime-api/node/conversations/session-config-utils');
        const deviceId = getLocalSessionDeviceId();
        try {
          if (native) {
            await native.assertCurrent();
            if (!native.canReadSession(sessionId, employeeId)) throw new Error('Chat access denied');
          } else if (remote) {
            if (remote.deviceId !== deviceId || !await remote.canAccessAttention?.({ sessionId, employeeId, recipientEmails: [] })) {
              throw new Error('Chat access denied');
            }
          } else {
            const { isAuthenticatedLocalSdkRequest } = await import('../services/sdk/local-sdk-authorization');
            if (!isAuthenticatedLocalSdkRequest(req)) throw new Error('Chat access denied');
          }
          const { assertCanonicalChatScope } = await import('@aglit-ai/runtime-api/node/conversations/canonical-chat-scope');
          if (!deviceId) throw new Error('Original device required');
          assertCanonicalChatScope({ userDataPath: storageManager.userDataPath, sessionId,
            authorizedEmployeeId: employeeId, authorizedDeviceId: deviceId, requirePersistedScope: true });
        } catch {
          return res.status(403).json({ error: 'Original authenticated chat required' });
        }
        const { clearDisplayedFollowUpSuggestions } = await import('../services/tool/first-party-providers/system/follow-up-suggestions');
        try {
          const conversation = await chatHistoryService.getConversationById(sessionId, employeeId, {
            includeMessages: false, includeToolExecutions: false,
          });
          if (!conversation?.sessionPath || conversation.employeeId !== employeeId) {
            return res.status(404).json({ error: 'Conversation not found' });
          }
          await clearDisplayedFollowUpSuggestions(conversation.sessionPath, revision);
          return res.json({ success: true });
        } catch (error) {
          console.error('[ChatSuggestions] Acknowledgement failed', error);
          return res.status(503).json({ error: 'Suggestion acknowledgement unavailable' });
        }
      },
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
      path: '/:employeeId/stream',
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
      path: '/:sessionId/voice/offer',
      method: 'POST',
      handler: createCodexNativeVoiceHandler(storageManager, false),
    },
    {
      path: '/:sessionId/voice/stop',
      method: 'POST',
      handler: createCodexNativeVoiceHandler(storageManager, true),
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
      const employeeId = req.query.employeeId as string | undefined;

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
      const requestedEmployeeId =
        typeof req.body?.employeeId === 'string' && req.body.employeeId.trim().length > 0
          ? req.body.employeeId.trim()
          : '';

      if (!sessionId || !streamId || !requestedEmployeeId) {
        return res.status(400).json({
          success: false,
          error: 'sessionId, streamId, and employeeId are required',
        });
      }
      if (!desktopService) {
        return res.status(503).json({
          success: false,
          error: 'DesktopService is not available',
        });
      }

      await desktopService.stopDesktopStream(requestedEmployeeId, sessionId, streamId, reason);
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
    const employeeId = typeof req.query.employeeId === 'string' ? req.query.employeeId.trim() : '';
    const primaryLaptopDeviceId = customerGuestConsoleReceipt(req)?.deviceId ?? (
      typeof req.query.deviceId === 'string' ? req.query.deviceId.trim() : '');
    if (!employeeId || !primaryLaptopDeviceId) {
      return res.status(400).json({ error: 'Explicit employeeId and deviceId are required' });
    }
    const native = customerGuestConsoleReceipt(req);
    if (native) {
      await native.assertCurrent();
      const local = await customerPhoneScope(storageManager, employeeId);
      if (!local || primaryLaptopDeviceId !== native.deviceId)
        return res.status(403).json({ error: 'Original native employee required' });
      return res.json({ ...resolveEmployeeDeviceInventory(local.registry, local.assignments, local.scope), participants: [] });
    }
      const installedDeviceId = await systemSettingsService.getSetting<string>('remoteAccessDeviceId');
      const admittedDevice = (req as RemoteAccessRequest).authorizedSessionEventScope?.deviceId;
      const originalOperator = isAuthenticatedLocalSdkRequest(req) &&
        isSourceDevelopmentSdkOperator(req, storageManager.userDataPath);
      if (installedDeviceId?.trim() !== primaryLaptopDeviceId ||
          (!originalOperator && admittedDevice !== primaryLaptopDeviceId)) {
        return res.status(403).json({ error: 'Authenticated original installation required' });
      }
      const local = await customerPhoneScope(storageManager, employeeId);
      if (local?.personalOwner) {
        const remote = req as RemoteAccessRequest;
        const sharing = desktopTeamExtension()?.simulators;
        const owner = originalOperator ||
          remote.remoteUser?.email?.trim().toLowerCase() === local.personalOwner.email.trim().toLowerCase();
        if (!owner && (remote.employeeId !== employeeId || !sharing?.isAuthorizedViewer(remote))) {
          return res.status(403).json({ error: 'Authorized desktop viewer required' });
        }
        await local.scope.assertCurrent();
        const inventory = resolveEmployeeDeviceInventory(local.registry, local.assignments, local.scope);
        if (owner) return res.json({ ...inventory, participants: [] });
        const sharedIds = sharing?.sharedDeviceIds(storageManager.userDataPath) ?? new Set<string>();
        const simulators = inventory.devices.filter(device => sharing?.isShared(device, primaryLaptopDeviceId, sharedIds) === true);
        // An authorized team viewer without shared simulators still watches the
        // primary computer; the owner's private registry stays out of the reply.
        return res.json({
          assignment: { ...inventory.assignment, additionalDeviceIds: simulators.map(device => device.deviceId) },
          devices: [...inventory.devices.filter(device => device.deviceId === primaryLaptopDeviceId), ...simulators],
          participants: [],
        });
      }
      const employee = await employeeManagementService.getInstalledEmployee();
      return res.json({
        assignment: null,
        devices: [{
          deviceId: primaryLaptopDeviceId,
          displayName: employee.name,
          kind: 'laptop',
          platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' :
            process.platform === 'linux' ? 'linux' : 'other',
          capabilities: ['screen_view', 'pointer_input', 'text_input', 'terminal', 'files'],
          availability: 'online',
        }],
        participants: [],
      });
  };

  const startDesktopLiveStreamHandler = async (req: Request, res: Response) => {
    try {
      if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
        return;
      }
      const { sessionId } = req.params;
      const requestedEmployeeId =
        typeof req.body?.employeeId === 'string' && req.body.employeeId.trim().length > 0
          ? req.body.employeeId.trim()
          : '';
      const requestScopedEmployeeId =
        typeof (req as Request & { employeeId?: unknown }).employeeId === 'string' &&
        (req as Request & { employeeId?: string }).employeeId!.trim().length > 0
          ? (req as Request & { employeeId?: string }).employeeId!.trim()
          : '';
      const native = customerGuestConsoleReceipt(req);
      await native?.assertCurrent();
      const authorizedEmployeeId = native?.employeeId || requestScopedEmployeeId;
      const localAuthorized = isAuthenticatedLocalSdkRequest(req) || isNativeHistoryIpcRequest(req);
      if (authorizedEmployeeId && requestedEmployeeId && authorizedEmployeeId !== requestedEmployeeId) {
        return res.status(403).json({ success: false, error: 'Employee access denied' });
      }
      if (!localAuthorized && !authorizedEmployeeId) {
        return res.status(403).json({ success: false, error: 'Authorized employee owner required' });
      }
      const resolvedEmployeeId = authorizedEmployeeId || requestedEmployeeId ||
        (await employeeManagementService.getInstalledEmployee()).id;
      if (!await employeeManagementService.getAgent(resolvedEmployeeId, { skipProviderHydration: true })) {
        return res.status(404).json({ success: false, error: 'Employee profile unavailable' });
      }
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
      const displayBoundsPromise = withDesktopStartTimeout(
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
        await displayBoundsPromise;
        await desktopService.ensureDesktopStreamStarted({
          employeeId: resolvedEmployeeId,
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
          employeeId: resolvedEmployeeId,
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
            resolvedEmployeeId,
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

      const displayBounds = await displayBoundsPromise;
      const seededFirstFrame =
        interactiveResult.pending === true
          ? null
          : await withDesktopStartTimeout(
              desktopService.seedInteractiveStreamFrame({
                employeeId: resolvedEmployeeId,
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
                  resolvedEmployeeId,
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
  }, baseRouter);
  console.log('✅ [ChatsRouter] Registered all chat routes');

  return baseRouter.getRouter();
}
