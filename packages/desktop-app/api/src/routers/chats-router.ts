import { Request, Response } from 'express';
import * as fs from 'fs';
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
  emitEventToSession,
  getActiveProviderInvocations,
  GlobalSessionEventSubscriber,
  killProcessBySessionId,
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
import { updateSessionVoiceMode } from '../services/chat/chat-history-service';
import { PendingUserMessageService } from '../services/chat/pending-user-message-service';
import { SessionTodoService } from '../services/chat/session-todo-service';
import { BrowserService } from '../services/core/browser/browser-automation-service';
import { WindowRecordingService } from '../services/core/window/window-recording-service';
import { DesktopService } from '../services/core/desktop-automation-service';
import {
  RemoteDesktopWebRtcService,
  filterWebRtcSessionsForCurrentRuntimeGeneration,
  getRemoteDesktopWebRtcIceServers,
  resolveRemoteDesktopWebRtcIceServersAsync,
} from '../services/core/desktop/remote-desktop-webrtc-service';
import { RemoteDesktopHostService } from '../services/core/desktop/remote-desktop-host-service';
import { emitRemoteDesktopWebRtcRequest } from '../services/core/desktop/remote-desktop-webrtc-request-bus';
import {
  dispatchWebRtcInput,
  readRemoteClipboardText,
  tryDispatchDirectDesktopWebRtcInput,
  type WebRtcInputCoordinateSystem,
  type WebRtcInputMessage,
  type WebRtcInputTarget,
} from '../services/core/desktop/remote-desktop-webrtc-input-dispatch';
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
import { readSessionAgentIdFromPath } from '../services/chat/session-path-resolver';
import { ProactiveExamplePhrasesService } from '../services/chat/proactive-example-phrases-service';
import { PersonalizationService } from '../services/home/personalization-service';
import { resolveManagedWorkspacePrimaryAgentId } from '../services/workspace/workspace-service';
import { RemoteSessionService } from '../services/remote/remote-session-service';
import { TaskService } from '../services/task/task-service';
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
import {
  buildHomePersonalizationScopeId,
  DEFAULT_HOME_PERSONALIZATION_SCOPE_ID,
} from '../utils/home-personalization-scope';
import type { RemoteAccessRequest } from '../middleware/remote-api-access-security-middleware';
import {
  applyRemoteSseHeaders,
  wrapRemoteSseWrite,
  writeRemoteSseComment,
  writeRemoteSseData,
} from './remote-access-sse';

type DesktopDisplayBounds = { x?: number; y?: number; width: number; height: number };
type DesktopStartInteractiveResult = Awaited<ReturnType<DesktopService['startInteractiveCapture']>> & {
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

const parseCoordinateSystem = (value: unknown): WebRtcInputCoordinateSystem | undefined =>
  value === 'viewport' || value === 'window' || value === 'display' || value === 'screen'
    ? value
    : undefined;
const WORKER_WEBRTC_ICE_SERVERS_HEADER = 'x-aglit-worker-webrtc-ice-servers';
const REMOTE_ACCESS_REQUEST_HEADER = 'x-aglit-remote-access-request';
const WEBRTC_HOST_READY_TIMEOUT_MS = 30_000;
const WEBRTC_HOST_READY_FAST_ACK_TIMEOUT_MS = 2_500;

const peekWebRtcHostReady = async (hostReadyPromise: Promise<boolean>): Promise<boolean> =>
  Promise.race([
    hostReadyPromise,
    new Promise<boolean>(resolve => {
      setTimeout(() => resolve(false), WEBRTC_HOST_READY_FAST_ACK_TIMEOUT_MS);
    }),
  ]);

const readWorkerWebRtcIceServersHeader = (req: Request): unknown => {
  const raw = req.headers[WORKER_WEBRTC_ICE_SERVERS_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' || value.trim().length === 0) {
    return null;
  }
  try {
    return JSON.parse(value);
  } catch (error) {
    console.warn('[ChatsRouter] Ignoring invalid worker WebRTC ICE header:', error);
    return null;
  }
};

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

const parseWebRtcInputTarget = (value: unknown): WebRtcInputTarget | null => {
  if (!value || typeof value !== 'object') {
    return null;
  }
  const record = value as Record<string, unknown>;
  const streamType =
    record.streamType === 'desktop' ||
    record.streamType === 'app' ||
    record.streamType === 'browser'
      ? record.streamType
      : null;
  if (!streamType) {
    return null;
  }
  const tabId = toFiniteNumber(record.tabId);
  const displayId = toFiniteNumber(record.displayId);
  return {
    streamType,
    ...(toTrimmedString(record.appId) ? { appId: toTrimmedString(record.appId) ?? undefined } : {}),
    ...(toTrimmedString(record.windowId)
      ? { windowId: toTrimmedString(record.windowId) ?? undefined }
      : {}),
    ...(tabId !== null ? { tabId: Math.trunc(tabId) } : {}),
    ...(displayId !== null ? { displayId: Math.trunc(displayId) } : {}),
  };
};

const parseWebRtcInputMessage = (body: unknown): WebRtcInputMessage | null => {
  if (!body || typeof body !== 'object') {
    return null;
  }
  const record = body as Record<string, unknown>;
  const type = toTrimmedString(record.type);
  const target = parseWebRtcInputTarget(record.target);
  const coordinateSystem = parseCoordinateSystem(record.coordinateSystem);
  if (!type || !target) {
    return null;
  }
  switch (type) {
    case 'focus':
      return { type: 'focus', target };
    case 'move': {
      const x = toFiniteNumber(record.x);
      const y = toFiniteNumber(record.y);
      return x === null || y === null
        ? null
        : { type: 'move', target, x, y, ...(coordinateSystem ? { coordinateSystem } : {}) };
    }
    case 'mouseDown':
    case 'mouseDrag':
    case 'mouseUp': {
      const x = toFiniteNumber(record.x);
      const y = toFiniteNumber(record.y);
      return x === null || y === null
        ? null
        : {
            type,
            target,
            x,
            y,
            clickType: record.clickType === 'right' ? 'right' : 'left',
            ...(coordinateSystem ? { coordinateSystem } : {}),
          };
    }
    case 'click': {
      const x = toFiniteNumber(record.x);
      const y = toFiniteNumber(record.y);
      return x === null || y === null
        ? null
        : {
            type: 'click',
            target,
            x,
            y,
            clickType:
              record.clickType === 'right' || record.clickType === 'double'
                ? record.clickType
                : 'left',
            ...(coordinateSystem ? { coordinateSystem } : {}),
          };
    }
    case 'drag': {
      const fromX = toFiniteNumber(record.fromX);
      const fromY = toFiniteNumber(record.fromY);
      const toX = toFiniteNumber(record.toX);
      const toY = toFiniteNumber(record.toY);
      return fromX === null || fromY === null || toX === null || toY === null
        ? null
        : {
            type: 'drag',
            target,
            fromX,
            fromY,
            toX,
            toY,
            ...(coordinateSystem ? { coordinateSystem } : {}),
          };
    }
    case 'scroll':
      return {
        type: 'scroll',
        target,
        ...(toFiniteNumber(record.deltaX) !== null
          ? { deltaX: toFiniteNumber(record.deltaX) ?? 0 }
          : {}),
        ...(toFiniteNumber(record.deltaY) !== null
          ? { deltaY: toFiniteNumber(record.deltaY) ?? 0 }
          : {}),
        ...(toFiniteNumber(record.x) !== null ? { x: toFiniteNumber(record.x) ?? 0 } : {}),
        ...(toFiniteNumber(record.y) !== null ? { y: toFiniteNumber(record.y) ?? 0 } : {}),
        ...(coordinateSystem ? { coordinateSystem } : {}),
      };
    case 'gesture': {
      const gestureType =
        record.gestureType === 'touchpad_expand' || record.gestureType === 'show_desktop'
          ? record.gestureType
          : null;
      if (!gestureType) {
        return null;
      }
      return {
        type: 'gesture',
        target,
        gestureType,
        ...(toFiniteNumber(record.x) !== null ? { x: toFiniteNumber(record.x) ?? 0 } : {}),
        ...(toFiniteNumber(record.y) !== null ? { y: toFiniteNumber(record.y) ?? 0 } : {}),
        ...(coordinateSystem ? { coordinateSystem } : {}),
      };
    }
    case 'type':
      return typeof record.text === 'string'
        ? {
            type: 'type',
            target,
            text: record.text,
            ...(record.sensitive === true ? { sensitive: true } : {}),
          }
        : null;
    case 'clipboard':
      return typeof record.text === 'string'
        ? {
            type: 'clipboard',
            target,
            text: record.text,
            ...(record.sensitive === true ? { sensitive: true } : {}),
          }
        : null;
    case 'key':
      return typeof record.key === 'string'
        ? {
            type: 'key',
            target,
            key: record.key,
            ...(record.modifiers && typeof record.modifiers === 'object'
              ? { modifiers: record.modifiers }
              : {}),
          }
        : null;
    default:
      return null;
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
  const remoteDesktopWebRtcService = container.resolve(RemoteDesktopWebRtcService);
  const remoteDesktopHostService = container.resolve(RemoteDesktopHostService);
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
  const proactiveExamplePhrasesService = container.resolve(ProactiveExamplePhrasesService);
  const personalizationService = container.resolve(PersonalizationService);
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

  const resolveInitSessionAgentId = async (
    explicitAgentId: string | null,
    workspaceId: string | null
  ): Promise<string | null> => {
    if (explicitAgentId?.trim()) {
      const trimmedAgentId = explicitAgentId.trim();
      return (await resolveInstalledAgentId(trimmedAgentId)) ?? trimmedAgentId;
    }

    if (!workspaceId?.trim()) {
      return null;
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

      // Send initial list of active sessions. Do not filter by agent ID here:
      // remote scoped chats can involve legacy, scoped, and primary assistant
      // agent IDs while still referring to the same live session surface.
      const initialSessions = getActiveProviderInvocations();
      writeRemoteSseData(remoteReq, res, { type: 'sessions', sessions: initialSessions });

      let cleanedUp = false;
      let subscriber: ((sessions: any[], changeReason: ActiveSessionsChangeReason) => void) | null =
        null;
      let globalSub: GlobalSessionEventSubscriber | null = null;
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
      };

      // Create subscriber for updates.
      subscriber = (sessions: any[], changeReason: ActiveSessionsChangeReason) => {
        if (res.writableEnded) {
          cleanup();
          return;
        }
        if (!writeRemoteSseData(remoteReq, res, { type: 'sessions', sessions })) {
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
        if (
          !writeRemoteSseData(remoteReq, res, {
            type: 'session_event',
            sessionId: sid,
            agentId: aid,
            event: evt,
          })
        ) {
          cleanup();
        }
      };
      subscribeToGlobalSessionEvents(globalSub);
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
    }
  );

  /**
   * GET /chats/:sessionId/events/stream
   * SSE stream for session-specific events
   */
  const sessionEventsStreamHandler = createTypedHandler<'/chats/{sessionId}/events/stream', 'get'>(
    async (req, res) => {
      const { sessionId } = req.params;
      const remoteReq = req as RemoteAccessRequest;
      applyRemoteSseHeaders(remoteReq, res);

      if (!sessionId) {
        // SSE headers are already set by BaseRouter, so use SSE format for errors
        writeRemoteSseData(remoteReq, res, { type: 'error', error: 'Session ID is required' });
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

      // Track consecutive write failures
      let consecutiveWriteFailures = 0;
      const MAX_CONSECUTIVE_FAILURES = 3;
      let clientDisconnected = false;
      let currentStreamId: string | null = session?.streamId ?? null;
      let globalEventHandler: GlobalSessionEventSubscriber | null = null;
      let idleSnapshotInterval: ReturnType<typeof setInterval> | null = null;
      let sessionEventSubscribed = false;
      let keepAliveInterval: ReturnType<typeof setInterval> | null = null;

      const isClientConnectionClosed = (): boolean =>
        res.writableEnded ||
        res.destroyed ||
        Boolean((req as { destroyed?: boolean }).destroyed) ||
        Boolean((req as { socket?: { destroyed?: boolean } }).socket?.destroyed);

      const sessionEventSubscriber = (event: Record<string, unknown>) => {
        if (isClientConnectionClosed()) {
          handleDisconnect();
          return;
        }
        try {
          const ok = writeRemoteSseData(remoteReq, res, event);
          if (!ok) {
            if (isClientConnectionClosed()) {
              handleDisconnect();
              return;
            }
            throw new Error('Failed to write SSE payload');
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

      // Always keep a session-level subscriber registered for the lifetime of the
      // SSE connection. Provider stream subscriptions are an optimization for active
      // sessions, but approval/tool completion events may be emitted after a session
      // has transitioned back to idle. If we only subscribe at the provider-stream
      // layer, remote/web clients can miss those events during active -> idle handoff.
      sessionEventSubscribed = addSessionEventSubscriber(sessionId, sessionEventSubscriber);

      function handleDisconnect() {
        if (clientDisconnected) return;
        clientDisconnected = true;
        if (keepAliveInterval) {
          clearInterval(keepAliveInterval);
          keepAliveInterval = null;
        }
        if (idleSnapshotInterval) {
          clearInterval(idleSnapshotInterval);
          idleSnapshotInterval = null;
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
        }
      }

      // If no active invocation, check if the session exists on disk (idle session)
      if (!session) {
        const agentIdForSession = resolveAgentIdForSession(sessionId, undefined, storageManager);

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
          idleSnapshotInterval = setInterval(() => {
            if (res.writableEnded) {
              if (idleSnapshotInterval) {
                clearInterval(idleSnapshotInterval);
                idleSnapshotInterval = null;
              }
              return;
            }
            try {
              const snapshots = liveStreamStateService.loadStateWithFrames(
                agentIdForSession,
                sessionId
              );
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
                `[SessionEventsStream] Idle snapshot poll failed for ${sessionId}:`,
                snapshotError
              );
            }
          }, 2000);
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
            const snapshots = liveStreamStateService.loadStateWithFrames(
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
        if (isClientConnectionClosed()) {
          handleDisconnect();
          return;
        }
        if (!writeRemoteSseComment(remoteReq, res)) {
          handleDisconnect();
        }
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

      markSessionAsUserCancelled(sessionId);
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
      const stats = searchService.getStats();
      console.log('🔍 [ChatsRouter] Search request:', {
        query,
        limit,
        indexedCount: stats.totalIndexed,
      });

      if (stats.totalIndexed === 0) {
        console.log('🔍 [ChatsRouter] Index empty, starting indexing...');
        const indexStats = await searchService.indexAllConversations();
        console.log('🔍 [ChatsRouter] Indexing complete:', indexStats);
      }

      const results = await searchService.search(query, limit);
      console.log('🔍 [ChatsRouter] Search results:', results.length);

      res.json({
        success: true,
        results: results.map(r => ({
          sessionId: r.sessionId,
          agentId: r.agentId,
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
        ...(remoteAuthUserEmail ? { remoteAuthUserEmail } : {}),
      });

      const activeSessionMap = buildActiveSessionStateMap(getActiveProviderInvocations());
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
          includeFullToolData: parseBooleanQuery('includeFullToolData', true),
          messageLimit: parsePositiveIntQuery('messageLimit'),
          messageOffset: parsePositiveIntQuery('messageOffset'),
          toolExecutionLimit: parsePositiveIntQuery('toolExecutionLimit'),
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

    const rawLimit =
      typeof req.body?.limit === 'number'
        ? req.body.limit
        : typeof req.query?.limit === 'string'
          ? Number(req.query.limit)
          : undefined;
    const normalizedLimit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(6, Math.floor(rawLimit)))
        : 6;

    try {
      const generated = await proactiveExamplePhrasesService.generateForSession({
        sessionId: sessionId === 'hidden' ? null : sessionId,
        agentId: resolvedAgentId.trim(),
        limit: normalizedLimit,
      });

      return res.status(200).json({
        success: true,
        sessionId,
        agentId: resolvedAgentId.trim(),
        phrases: generated.phrases,
        generatedAt: generated.generatedAt,
        contextSummary: generated.contextSummary,
      });
    } catch (error) {
      console.error('❌ [ChatsRouter] Failed to generate proactive example phrases:', error);
      return res.status(500).json({
        success: false,
        error:
          error instanceof Error ? error.message : 'Failed to generate proactive example phrases',
      });
    }
  };

  baseRouter.registerRoutes([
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

  const createRemoteDesktopWebRtcSessionHandler = async (req: Request, res: Response) => {
    try {
      if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
        return;
      }
      const { sessionId } = req.params;
      const streamType =
        req.body?.streamType === 'desktop' ||
        req.body?.streamType === 'app' ||
        req.body?.streamType === 'browser'
          ? req.body.streamType
          : undefined;
      const appId = typeof req.body?.appId === 'string' ? req.body.appId.trim() : '';
      const appName = typeof req.body?.appName === 'string' ? req.body.appName.trim() : '';
      const windowId = typeof req.body?.windowId === 'string' ? req.body.windowId.trim() : '';
      const windowTitle =
        typeof req.body?.windowTitle === 'string' ? req.body.windowTitle.trim() : '';
      const displayId =
        typeof req.body?.displayId === 'number' && Number.isFinite(req.body.displayId)
          ? req.body.displayId
          : null;
      const captureSpeakerAudio =
        typeof req.body?.captureSpeakerAudio === 'boolean'
          ? req.body.captureSpeakerAudio
          : undefined;
      const sendViewerMicrophoneAudio =
        typeof req.body?.sendViewerMicrophoneAudio === 'boolean'
          ? req.body.sendViewerMicrophoneAudio
          : undefined;
      const target = {
        ...(streamType ? { streamType } : {}),
        ...(appId ? { appId } : {}),
        ...(appName ? { appName } : {}),
        ...(windowId ? { windowId } : {}),
        ...(windowTitle ? { windowTitle } : {}),
        ...(displayId != null ? { displayId } : {}),
        ...(captureSpeakerAudio !== undefined ? { captureSpeakerAudio } : {}),
        ...(sendViewerMicrophoneAudio !== undefined ? { sendViewerMicrophoneAudio } : {}),
      };
      const hostContext = remoteDesktopHostService.resolveConnectContext({
        agentId: toTrimmedString(req.body?.agentId),
        sessionId,
        streamId: typeof req.body?.streamId === 'string' ? req.body.streamId.trim() : '',
        target,
      });
      const streamId = hostContext.streamId;
      console.log('[ChatsRouter] createRemoteDesktopWebRtcSessionHandler:request', {
        originalUrl: req.originalUrl,
        path: req.path,
        params: req.params,
        query: req.query,
        body: req.body,
      });
      if (!sessionId || !streamId) {
        return res
          .status(400)
          .json({ success: false, error: 'sessionId and streamId are required' });
      }

      const requestAgentId = hostContext.agentId;
      const iceServers = await resolveRemoteDesktopWebRtcIceServersAsync(
        readWorkerWebRtcIceServersHeader(req)
      );
      const session = remoteDesktopWebRtcService.createSession(
        requestAgentId,
        sessionId,
        streamId,
        target,
        iceServers
      );
      const sessionIceServers = session.iceServers ?? getRemoteDesktopWebRtcIceServers();
      emitEventToSession(sessionId, {
        type: 'remote_desktop_webrtc_request',
        sessionId,
        data: {
          streamId,
          webrtcSessionId: session.sessionId,
          chatSessionId: sessionId,
          iceServers: sessionIceServers,
          agentId: requestAgentId,
          ...(streamType ? { streamType } : {}),
          ...(appId ? { appId } : {}),
          ...(appName ? { appName } : {}),
          ...(windowId ? { windowId } : {}),
          ...(windowTitle ? { windowTitle } : {}),
          ...(displayId != null ? { displayId } : {}),
          ...(captureSpeakerAudio !== undefined ? { captureSpeakerAudio } : {}),
          ...(sendViewerMicrophoneAudio !== undefined ? { sendViewerMicrophoneAudio } : {}),
        },
        timestamp: new Date().toISOString(),
      });
      emitRemoteDesktopWebRtcRequest({
        streamId,
        webrtcSessionId: session.sessionId,
        chatSessionId: sessionId,
        ...(requestAgentId ? { agentId: requestAgentId } : {}),
        iceServers: sessionIceServers,
        ...(streamType ? { streamType } : {}),
        ...(appId ? { appId } : {}),
        ...(appName ? { appName } : {}),
        ...(windowId ? { windowId } : {}),
        ...(windowTitle ? { windowTitle } : {}),
        ...(displayId != null ? { displayId } : {}),
        ...(captureSpeakerAudio !== undefined ? { captureSpeakerAudio } : {}),
        ...(sendViewerMicrophoneAudio !== undefined ? { sendViewerMicrophoneAudio } : {}),
      });
      return res.json({
        success: true,
        sessionId: session.sessionId,
        chatSessionId: session.chatSessionId,
        streamId: session.streamId,
        target: session.target,
        iceServers: sessionIceServers,
        createdAt: session.createdAt,
      });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to create WebRTC session:', error);
      return res.status(500).json({
        success: false,
        error: error?.message || 'Failed to create WebRTC session',
      });
    }
  };

  const getRemoteDesktopWebRtcHostStatusHandler = async (_req: Request, res: Response) => {
    return res.json(remoteDesktopHostService.getStatus(remoteDesktopWebRtcService));
  };

  const connectRemoteDesktopWebRtcHostHandler = async (req: Request, res: Response) => {
    try {
      if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
        return;
      }
      const streamType =
        req.body?.streamType === 'desktop' ||
        req.body?.streamType === 'app' ||
        req.body?.streamType === 'browser'
          ? req.body.streamType
          : undefined;
      const appId = typeof req.body?.appId === 'string' ? req.body.appId.trim() : '';
      const appName = typeof req.body?.appName === 'string' ? req.body.appName.trim() : '';
      const windowId = typeof req.body?.windowId === 'string' ? req.body.windowId.trim() : '';
      const windowTitle =
        typeof req.body?.windowTitle === 'string' ? req.body.windowTitle.trim() : '';
      const displayId =
        typeof req.body?.displayId === 'number' && Number.isFinite(req.body.displayId)
          ? req.body.displayId
          : null;
      const captureSpeakerAudio =
        typeof req.body?.captureSpeakerAudio === 'boolean'
          ? req.body.captureSpeakerAudio
          : undefined;
      const sendViewerMicrophoneAudio =
        typeof req.body?.sendViewerMicrophoneAudio === 'boolean'
          ? req.body.sendViewerMicrophoneAudio
          : undefined;
      const target = {
        ...(streamType ? { streamType } : {}),
        ...(appId ? { appId } : {}),
        ...(appName ? { appName } : {}),
        ...(windowId ? { windowId } : {}),
        ...(windowTitle ? { windowTitle } : {}),
        ...(displayId != null ? { displayId } : {}),
        ...(captureSpeakerAudio !== undefined ? { captureSpeakerAudio } : {}),
        ...(sendViewerMicrophoneAudio !== undefined ? { sendViewerMicrophoneAudio } : {}),
      };
      const hostContext = remoteDesktopHostService.resolveConnectContext({
        agentId: toTrimmedString(req.body?.agentId),
        sessionId: toTrimmedString(req.body?.sessionId),
        chatSessionId: toTrimmedString(req.body?.chatSessionId),
        streamId: typeof req.body?.streamId === 'string' ? req.body.streamId.trim() : '',
        target,
      });
      const iceServers = await resolveRemoteDesktopWebRtcIceServersAsync(
        readWorkerWebRtcIceServersHeader(req)
      );
      const session = remoteDesktopWebRtcService.createSession(
        hostContext.agentId,
        hostContext.chatSessionId,
        hostContext.streamId,
        target,
        iceServers
      );
      const sessionIceServers = session.iceServers ?? getRemoteDesktopWebRtcIceServers();
      // Register the waiter before emitting. The renderer can acknowledge immediately via IPC,
      // and registering afterward can miss the ready signal and incorrectly fail with 503.
      const webrtcSessionId = session.sessionId;
      const hostReadyPromise = new Promise<boolean>(resolve => {
        const pendingMap =
          (globalThis as any).pendingWebrtcHostReady ||
          ((globalThis as any).pendingWebrtcHostReady = new Map());
        const timer = setTimeout(() => {
          pendingMap.delete(webrtcSessionId);
          resolve(false);
        }, WEBRTC_HOST_READY_TIMEOUT_MS);
        pendingMap.set(webrtcSessionId, { resolve, timer });
      });
      emitEventToSession(hostContext.chatSessionId, {
        type: 'remote_desktop_webrtc_request',
        sessionId: hostContext.chatSessionId,
        data: {
          streamId: hostContext.streamId,
          webrtcSessionId: session.sessionId,
          chatSessionId: hostContext.chatSessionId,
          iceServers: sessionIceServers,
          agentId: hostContext.agentId,
          ...(streamType ? { streamType } : {}),
          ...(appId ? { appId } : {}),
          ...(appName ? { appName } : {}),
          ...(windowId ? { windowId } : {}),
          ...(windowTitle ? { windowTitle } : {}),
          ...(displayId != null ? { displayId } : {}),
          ...(captureSpeakerAudio !== undefined ? { captureSpeakerAudio } : {}),
          ...(sendViewerMicrophoneAudio !== undefined ? { sendViewerMicrophoneAudio } : {}),
        },
        timestamp: new Date().toISOString(),
      });
      emitRemoteDesktopWebRtcRequest({
        streamId: hostContext.streamId,
        webrtcSessionId: session.sessionId,
        chatSessionId: hostContext.chatSessionId,
        agentId: hostContext.agentId,
        iceServers: sessionIceServers,
        ...(streamType ? { streamType } : {}),
        ...(appId ? { appId } : {}),
        ...(appName ? { appName } : {}),
        ...(windowId ? { windowId } : {}),
        ...(windowTitle ? { windowTitle } : {}),
        ...(displayId != null ? { displayId } : {}),
        ...(captureSpeakerAudio !== undefined ? { captureSpeakerAudio } : {}),
        ...(sendViewerMicrophoneAudio !== undefined ? { sendViewerMicrophoneAudio } : {}),
      });

      hostReadyPromise.then(hostReady => {
        if (!hostReady) {
          console.warn('[ChatsRouter] WebRTC host readiness timed out', {
            chatSessionId: hostContext.chatSessionId,
            agentId: hostContext.agentId,
            streamId: hostContext.streamId,
            webrtcSessionId: session.sessionId,
            host: remoteDesktopHostService.getStatus(remoteDesktopWebRtcService),
          });
        }
      });
      const hostReady = await peekWebRtcHostReady(hostReadyPromise);
      const hostStatus = remoteDesktopHostService.getStatus(remoteDesktopWebRtcService);

      return res.json({
        success: true,
        sessionId: session.sessionId,
        chatSessionId: session.chatSessionId,
        agentId: session.agentId,
        streamId: session.streamId,
        target: session.target,
        iceServers: sessionIceServers,
        createdAt: session.createdAt,
        hostReady,
        host: hostStatus,
      });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to connect WebRTC host:', error);
      return res.status(500).json({
        success: false,
        error: error?.message || 'Failed to connect WebRTC host',
      });
    }
  };

  const listRemoteDesktopWebRtcSessionsHandler = async (req: Request, res: Response) => {
    const { sessionId } = req.params;
    const since = Number.parseInt(String(req.query?.since ?? '0'), 10);
    if (!sessionId) {
      return res.status(400).json({ success: false, error: 'sessionId is required' });
    }
    const sessions = remoteDesktopWebRtcService.listSessionsForChat(
      sessionId,
      Number.isFinite(since) ? since : 0
    );
    const routedSessions = await filterWebRtcSessionsForCurrentRuntimeGeneration(sessions);
    return res.json({ success: true, sessions: routedSessions });
  };

  const listAllRemoteDesktopWebRtcSessionsHandler = async (req: Request, res: Response) => {
    const since = Number.parseInt(String(req.query?.since ?? '0'), 10);
    const sessions = remoteDesktopWebRtcService.listSessionsSince(
      Number.isFinite(since) ? since : 0
    );
    const routedSessions = await filterWebRtcSessionsForCurrentRuntimeGeneration(sessions);
    return res.json({ success: true, sessions: routedSessions });
  };

  const submitRemoteDesktopWebRtcOfferHandler = async (req: Request, res: Response) => {
    if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
      return;
    }
    const { sessionId, webrtcSessionId } = req.params;
    const requestAgentId = toTrimmedString(req.body?.agentId);
    const sdp = typeof req.body?.sdp === 'string' ? req.body.sdp : '';
    const from = req.body?.from === 'host' ? 'host' : 'viewer';
    if (!sessionId || !webrtcSessionId || !requestAgentId || !sdp) {
      return res.status(400).json({
        success: false,
        error: 'sessionId, webrtcSessionId, agentId, and sdp are required',
      });
    }

    const existingSession = remoteDesktopWebRtcService.getSession(webrtcSessionId);
    if (!existingSession || existingSession.chatSessionId !== sessionId) {
      return res.status(404).json({ success: false, error: 'WebRTC session not found' });
    }
    if (existingSession.agentId !== requestAgentId) {
      return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
    }
    const session = remoteDesktopWebRtcService.setOffer(webrtcSessionId, from, sdp);
    if (!session) {
      return res.status(404).json({ success: false, error: 'WebRTC session not found' });
    }
    return res.json({ success: true, sessionId: session.sessionId, updatedAt: session.updatedAt });
  };

  const submitRemoteDesktopWebRtcAnswerHandler = async (req: Request, res: Response) => {
    if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
      return;
    }
    const { sessionId, webrtcSessionId } = req.params;
    const requestAgentId = toTrimmedString(req.body?.agentId);
    const rawBody = (req as Request & { rawBody?: Buffer | string }).rawBody;
    const sdp =
      typeof req.body === 'string'
        ? req.body.trim()
        : typeof req.body?.sdp === 'string'
          ? req.body.sdp.trim()
          : rawBody instanceof Buffer
            ? rawBody.toString('utf8').trim()
            : typeof rawBody === 'string'
              ? rawBody.trim()
              : '';
    const from =
      req.body?.from === 'viewer' || req.get('X-Aglit-WebRTC-From') === 'viewer'
        ? 'viewer'
        : 'host';
    if (!sessionId || !webrtcSessionId || !requestAgentId || !sdp) {
      return res.status(400).json({
        success: false,
        error: 'sessionId, webrtcSessionId, agentId, and sdp are required',
      });
    }

    const existingSession = remoteDesktopWebRtcService.getSession(webrtcSessionId);
    if (!existingSession || existingSession.chatSessionId !== sessionId) {
      return res.status(404).json({ success: false, error: 'WebRTC session not found' });
    }
    if (existingSession.agentId !== requestAgentId) {
      return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
    }
    const session = remoteDesktopWebRtcService.setAnswer(webrtcSessionId, from, sdp);
    if (!session) {
      return res.status(404).json({ success: false, error: 'WebRTC session not found' });
    }
    return res.json({ success: true, sessionId: session.sessionId, updatedAt: session.updatedAt });
  };

  const submitRemoteDesktopWebRtcIceHandler = async (req: Request, res: Response) => {
    if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
      return;
    }
    const { sessionId, webrtcSessionId } = req.params;
    const requestAgentId = toTrimmedString(req.body?.agentId);
    const from = req.body?.from === 'host' ? 'host' : 'viewer';
    const candidate = req.body?.candidate;
    if (!sessionId || !webrtcSessionId || !requestAgentId) {
      return res.status(400).json({
        success: false,
        error: 'sessionId, webrtcSessionId, and agentId are required',
      });
    }
    if (candidate === undefined) {
      console.warn(
        `⚠️ [ChatsRouter] Ignoring WebRTC ICE request with missing candidate for ${sessionId}/${webrtcSessionId}`
      );
      return res.json({
        success: true,
        sessionId: webrtcSessionId,
        updatedAt: Date.now(),
        ignored: true,
      });
    }

    const existingSession = remoteDesktopWebRtcService.getSession(webrtcSessionId);
    if (!existingSession || existingSession.chatSessionId !== sessionId) {
      return res.status(404).json({ success: false, error: 'WebRTC session not found' });
    }
    if (existingSession.agentId !== requestAgentId) {
      return res.status(403).json({ success: false, error: 'WebRTC session agent mismatch' });
    }
    const session = remoteDesktopWebRtcService.addIceCandidate(webrtcSessionId, from, candidate);
    if (!session) {
      return res.status(404).json({ success: false, error: 'WebRTC session not found' });
    }
    return res.json({ success: true, sessionId: session.sessionId, updatedAt: session.updatedAt });
  };

  const dispatchRemoteDesktopWebRtcInputHandler = async (req: Request, res: Response) => {
    try {
      if (!decryptRemoteAccessBodyIfNeeded(req, res)) {
        return;
      }
      const { sessionId } = req.params;
      const requestAgentId = toTrimmedString(req.body?.agentId);
      if (!sessionId) {
        return res.status(400).json({ success: false, error: 'sessionId is required' });
      }
      if (!requestAgentId) {
        return res.status(400).json({ success: false, error: 'agentId is required' });
      }
      const inputMessage = parseWebRtcInputMessage(req.body);
      if (!inputMessage) {
        return res.status(400).json({ success: false, error: 'Invalid WebRTC input payload' });
      }
      if (await tryDispatchDirectDesktopWebRtcInput(sessionId, inputMessage)) {
        return res.json({ success: true, directDesktop: true });
      }
      await dispatchWebRtcInput(requestAgentId, sessionId, inputMessage);
      return res.json({ success: true });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to dispatch WebRTC input:', error);
      return res.status(500).json({
        success: false,
        error: error?.message || 'Failed to dispatch WebRTC input',
      });
    }
  };

  const getRemoteDesktopWebRtcClipboardHandler = async (req: Request, res: Response) => {
    try {
      const sessionId = req.params.sessionId;
      const requestAgentId = typeof req.query.agentId === 'string' ? req.query.agentId.trim() : '';
      if (!sessionId || !requestAgentId) {
        return res.status(400).json({ success: false, error: 'sessionId and agentId are required' });
      }
      const text = await readRemoteClipboardText();
      return res.json({ success: true, text, mimeType: 'text/plain' });
    } catch (error: any) {
      console.error('❌ [ChatsRouter] Failed to read WebRTC clipboard:', error);
      return res.status(500).json({
        success: false,
        error: error?.message || 'Failed to read remote clipboard',
      });
    }
  };

  const getRemoteDesktopWebRtcEventsHandler = async (req: Request, res: Response) => {
    const { sessionId, webrtcSessionId } = req.params;
    const since = Number.parseInt(String(req.query?.since ?? '0'), 10);
    const role = req.query?.role === 'host' ? 'host' : 'viewer';
    if (!sessionId || !webrtcSessionId) {
      return res
        .status(400)
        .json({ success: false, error: 'sessionId and webrtcSessionId are required' });
    }

    const result = remoteDesktopWebRtcService.getEventsSince(
      webrtcSessionId,
      Number.isFinite(since) ? since : 0,
      role
    );
    if (!result || result.session.chatSessionId !== sessionId) {
      return res.status(404).json({ success: false, error: 'WebRTC session not found' });
    }
    return res.json({
      success: true,
      sessionId: result.session.sessionId,
      streamId: result.session.streamId,
      events: result.events,
      updatedAt: result.session.updatedAt,
      session: {
        viewerLastSeenAt: result.session.viewerLastSeenAt,
        hostLastSeenAt: result.session.hostLastSeenAt,
        updatedAt: result.session.updatedAt,
        hasAnswer: Boolean(result.session.answerSdp),
      },
    });
  };

  const deleteRemoteDesktopWebRtcSessionHandler = async (req: Request, res: Response) => {
    const { sessionId, webrtcSessionId } = req.params;
    if (!sessionId || !webrtcSessionId) {
      return res
        .status(400)
        .json({ success: false, error: 'sessionId and webrtcSessionId are required' });
    }

    const session = remoteDesktopWebRtcService.deleteSession(webrtcSessionId);
    if (!session || session.chatSessionId !== sessionId) {
      return res.status(404).json({ success: false, error: 'WebRTC session not found' });
    }
    if (desktopService && session.streamId) {
      const captureAgentId =
        typeof session.agentId === 'string' && session.agentId.trim().length > 0
          ? session.agentId.trim()
          : 'root-agent';
      try {
        desktopService.stopInteractiveCapture({
          agentId: captureAgentId,
          sessionId,
          streamId: session.streamId,
        });
      } catch (error) {
        console.warn('⚠️ [ChatsRouter] Failed to stop interactive capture for WebRTC session:', {
          agentId: captureAgentId,
          sessionId,
          streamId: session.streamId,
          error,
        });
      }
    }
    return res.json({ success: true, sessionId: session.sessionId, streamId: session.streamId });
  };

  baseRouter.registerRoutes([
    {
      path: '/remote-desktop/webrtc/host',
      method: 'GET',
      handler: getRemoteDesktopWebRtcHostStatusHandler,
    },
    {
      path: '/remote-desktop/webrtc/connect',
      method: 'POST',
      handler: connectRemoteDesktopWebRtcHostHandler,
    },
    {
      path: '/remote-desktop/webrtc/sessions',
      method: 'GET',
      handler: listAllRemoteDesktopWebRtcSessionsHandler,
    },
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
      path: '/:sessionId/live-streams/desktop/start',
      method: 'POST',
      handler: startDesktopLiveStreamHandler,
    },
    {
      path: '/:sessionId/live-streams/desktop/stop',
      method: 'POST',
      handler: stopDesktopLiveStreamHandler,
    },
    {
      path: '/:sessionId/remote-desktop/webrtc/sessions',
      method: 'POST',
      handler: createRemoteDesktopWebRtcSessionHandler,
    },
    {
      path: '/:sessionId/remote-desktop/webrtc/sessions',
      method: 'GET',
      handler: listRemoteDesktopWebRtcSessionsHandler,
    },
    {
      path: '/:sessionId/remote-desktop/webrtc/input',
      method: 'POST',
      handler: dispatchRemoteDesktopWebRtcInputHandler,
    },
    {
      path: '/:sessionId/remote-desktop/webrtc/clipboard',
      method: 'GET',
      handler: getRemoteDesktopWebRtcClipboardHandler,
    },
    {
      path: '/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/offer',
      method: 'POST',
      handler: submitRemoteDesktopWebRtcOfferHandler,
    },
    {
      path: '/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/answer',
      method: 'POST',
      handler: submitRemoteDesktopWebRtcAnswerHandler,
    },
    {
      path: '/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/ice',
      method: 'POST',
      handler: submitRemoteDesktopWebRtcIceHandler,
    },
    {
      path: '/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId/events',
      method: 'GET',
      handler: getRemoteDesktopWebRtcEventsHandler,
    },
    {
      path: '/:sessionId/remote-desktop/webrtc/sessions/:webrtcSessionId',
      method: 'DELETE',
      handler: deleteRemoteDesktopWebRtcSessionHandler,
    },
  ]);

  console.log('✅ [ChatsRouter] Registered all chat routes');

  return baseRouter.getRouter();
}
