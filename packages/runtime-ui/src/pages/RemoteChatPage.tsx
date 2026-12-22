import { isConsoleViewerRequest, requestReference } from '../utils/remoteSignInDeviceLabel';
import { deviceFetch } from '../api/device-channel';
import { isHistoryTransportFailure, readHistoryWithRecovery } from '../components/chat/dialog/historyRecovery';
import { chatReadReconnectDelay, shouldRevokeChatRead } from '../utils/restoredChatRead';
import { desktopUpdateDelay, readDesktopUpdate, subscribeDesktopUpdates } from '../utils/desktopUpdate';
import { getPublicAppOrigin } from '../config/service-endpoints';
import { withLocalUserMessageIdentity } from '../components/chat/dialog/localUserMessage';
import { navigateWithinApp } from '../utils/appNavigation';
import { closeTopDialog } from '../hooks/useEscapeToClose';
import { authenticateRemoteDevicePairing, requiresRemoteDevicePairing, logRemoteAuthDiagnostic } from '@aglit-ai/public-api-client/browser-device-identity';
import { loadRegisteredDeviceFingerprint } from '../stores/remoteDeviceInventory';
import { fetchRemoteAuthenticatedAccountEmail } from '../utils/remoteAuthenticatedAccount';
import { subscribeWarmChatReads, warmChatReadRevision, warmChatReadInvalidation, revokeWarmChatRead } from '../utils/warmChatRead';
import { shouldEnrollMissingRemoteIdentityProof } from '../utils/remoteSurfaceAuthPayload';
import {
  authenticateRemoteSurfaceSession,
  REMOTE_ENROLLMENT_RETRY_MESSAGE,
  REMOTE_ENROLLMENT_UNAVAILABLE,
} from '../utils/remoteSurfaceAuthApi';
import { buildSessionAssetUrl } from '@/components/shared/SecureMedia';
import { useTypedTranslation } from '@/i18n';

import {
  FormEvent,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { AgentScenario, ChatUIMode, LiveStream, VisualFrame } from '@aglit-ai/types';
import {
  Provider,
  REMOTE_ACCESS_ERRORS,
  SessionConversation,
  normalizeChatModeParam,
} from '@aglit-ai/types';
import { Loader2, Monitor, ShieldCheck } from 'lucide-react';

import analyticsService from '../analytics';
import type { SendMessageAttachmentInput } from '../api/runtime-api';
import { isMobileNativeRuntimeView, isPrivateNativeRuntimeView, mobileNativeRuntimeDeviceId, mobileNativeRuntimeEmployeeId } from '../api/private-native-runtime';
import { NativeRuntimeAgentContext } from '../components/setup/CustomerHostAgentContext';
import { getRuntimeAPI } from '../api/runtime-api';
import { confirmNewChatProjectUse } from '../components/chat/new-chat/newChatProjectPreference';
import { runtimeAPI } from '../api/runtime-api';
import {
  CompanyEmailLoginDialog,
  type CompanyEmailLoginSuccessPayload,
} from '../components/CompanyEmailLoginDialog';
import { EmployeeLoadingState } from '../components/aglit/EmployeeLoadingState';
import {
  normalizePrimaryAssistantEmployeeId,
} from '../utils/employee-identity';
import { ChatDialog } from '../components/chat/dialog/ChatDialog';
import type { ChatDialogProps } from '../components/chat/dialog/types';
import { CompactChatHeader } from '../components/chat/multi-chat/CompactChatHeader';
import { canGoBackInApp } from '../utils/appHistoryDepth';
import {
  leaveMiniChatSession,
  minimizeMiniChatSession,
  setExpandedMiniChat,
  clearExpandedMiniChat,
} from '../components/chat/multi-chat/miniChatNavigation';
import { RemoteChatLoadingState } from '../components/remote/RemoteChatLoadingState';
import { OneTimeCodeField } from '../components/shared/OneTimeCodeField';
import { resolveScopedSecureMediaUrl } from '../components/shared/SecureMedia';
import {
  REMOTE_API_PREFIX,
  clearPublicChatAuthSessionId,
  clearPublicRuntimeApiKey,
  clearRemoteSessionToken,
  getDesktopLocalApiBaseUrl,
  getPublicChatSessionOwnerToken,
  getRemoteDeviceId,
  getRemoteUserEmail,
  getRemotePublicApiAuthHeaders,
  getRemoteSessionClientId,
  getRemoteSessionId,
  getRemoteSessionToken,
  getRemoteUserAuthHeaders,
  getResolvedPublicAuthContext,
  isRemoteAccessAuthReady,
  isRemoteAccessPagePath,
  isRemoteChatPagePath,
  resolveRemoteRuntimeApiBaseUrl,
  setRemoteSessionId,
} from '../config/api';
import { isElectronDesktopContext } from '../config/app-execution-context';
import { matchRemoteRoute } from '../config/remote-route-paths';
import {
  getRemoteRuntime,
  hasRemoteWorkspaceContext,
  isUserRemoteRuntime,
} from '../config/remote-runtime';
import { isFloatingChatViewport } from '../constants/responsiveLayout';
import {
  INITIAL_CHAT_HISTORY_READ,
} from '../constants/sessionHistoryPagination';
import { useActiveSessionsStream } from '../hooks/useActiveSessionsStream';
import { useChatRouteTarget } from '../hooks/useChatRouteTarget';
import { useChatViewedUpdate } from '../hooks/useChatViewedUpdate';
import { useActiveSessionsConnectionState } from '../hooks/useConnectionState';
import { executeTool } from '../hooks/useToolsAPI';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import {
  hasRemoteNewChatLaunchContent,
  matchesRemoteNewChatLaunchScope,
  runRemoteNewChatLaunchSend,
  useRemoteNewChatLaunchStore,
} from '../stores/remoteNewChatLaunchStore';
import { useRemoteResolvedContextStore } from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import {
  selectScopedConversation,
  useSessionConversationStore,
} from '../stores/sessionConversationStore';
import {
  deriveSessionActivityState,
  useSessionStreamingStore,
} from '../stores/sessionStreamingStore';
import {
  type MiniChatDescriptor,
  resolveMiniChatTitle,
  useWebChatDockStore,
} from '../stores/webChatDockStore';
import type { ApiAgent } from '../types/api';
import {
  readChatRouteSession,
  warmChatHistorySnapshot,
  type AuthorizedChatHistorySnapshot,
} from '../utils/chatRouteSessionRead';
import { HandoffUnreachableError, resolveChatRouteTarget } from '../utils/chatRouteTarget';
import { describeUnreachableHandoff } from '../utils/handoffUnreachableMessage';
import { isHandoffRelayed } from '../utils/handoffChatRelay';
import { HandoffRelayedChatView } from '../components/remote/HandoffRelayedChatView';
import { peekRemoteDeviceInventory } from '../stores/remoteDeviceInventory';
import { hasMobileRemoteAuthMaterial, requestMobileRemoteSessionMaterial } from '../utils/mobileEmbed';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';
import { publishRemoteChatSessionId } from '../utils/publishRemoteChatSessionId';
import {
  conflictsWithConcreteRemoteChatSession,
  resolveRemoteChatSessionId,
} from '../utils/remoteChatRouteSession';
import {
  resolveAuthenticatedConversationEmployeeId,
} from '../utils/remoteConversationIdentity';
import { getRemoteNewChatLaunchRetryDelay } from '../utils/remoteNewChatLaunchRetry';
import {
  notifyRemoteChatSessionChanged,
  readPreferredRemoteChatDesktopSnapshot,
  readPreferredRemoteChatSurface,
} from '../utils/remoteScopedNavigation';
import { buildRemoteDeviceAuthQuery } from '../utils/remoteWorkspaceAuthParams';
import { decodeScenarioContextParam, runAgentScenario } from '../utils/scenarios';
import { requesterEmailFromSession, ticketLabelFromSession } from '../utils/sessionParticipants';
import {
  beginOptimisticRemoteSessionTurn,
  markOptimisticRemoteSessionActive,
} from '../utils/sessionStreaming';
import { resolveRemoteChatBootstrapLoading } from './remoteChatBootstrapLoading';

// Use LiveStream directly - unified type with required identity fields
type PersistedStreamSnapshot = LiveStream;

type PersistedSnapshotCollection =
  | PersistedStreamSnapshot[]
  | Record<string, PersistedStreamSnapshot | null | undefined>
  | null
  | undefined;

interface RemoteChatConfigPayload {
  preferences?: {
    showBrowserStream?: boolean;
    showDesktopStream?: boolean;
    showTerminalStream?: boolean;
    hideToolUse?: boolean;
  };
  initialMessage?: string | null;
  customThemeCss?: string | null;
  browserSnapshotsBySession?: Record<string, PersistedSnapshotCollection>;
  terminalSnapshotsBySession?: Record<string, PersistedSnapshotCollection>;
  desktopSnapshotsBySession?: Record<string, PersistedSnapshotCollection>;
  requireApiKey?: boolean;
  authMode?: 'email';
  allowedEmailPatterns?: string[];
  activeSessionId?: string | null;
  /** Default mode for remote chat: true = voice/avatar, false = text chat */
  defaultVoiceMode?: boolean;
  scenarios?: AgentScenario[];
}


const resolveScenarioIdCandidates = (scenarioId: string | null): string[] => {
  if (typeof scenarioId !== 'string') {
    return [];
  }
  const trimmed = scenarioId.trim();
  if (!trimmed) {
    return [];
  }
  return [trimmed];
};

const findScenarioById = (
  agent: ApiAgent | null,
  scenarioId: string | null
): { scenario: AgentScenario | null; resolvedId: string | null } => {
  if (!agent || !Array.isArray(agent.scenarios)) {
    return { scenario: null, resolvedId: null };
  }
  const candidates = resolveScenarioIdCandidates(scenarioId);
  for (const candidateId of candidates) {
    const match = agent.scenarios.find(
      entry => entry && typeof entry.id === 'string' && entry.id === candidateId
    ) as AgentScenario | undefined;
    if (match) {
      return { scenario: match, resolvedId: candidateId };
    }
  }
  return { scenario: null, resolvedId: candidates.length > 0 ? candidates[0] : null };
};

const normalizeSnapshotCollection = (
  collection: PersistedSnapshotCollection
): PersistedStreamSnapshot[] => {
  if (!collection) {
    return [];
  }
  // Filter to valid LiveStreamEvents with required fields
  const isValidSnapshot = (snapshot: unknown): snapshot is PersistedStreamSnapshot =>
    Boolean(
      snapshot && typeof snapshot === 'object' && 'appId' in snapshot && 'appName' in snapshot
    );

  if (Array.isArray(collection)) {
    return collection.filter(isValidSnapshot);
  }
  if (typeof collection === 'object') {
    return Object.values(collection).filter(isValidSnapshot);
  }
  return [];
};

/**
 * Validate and normalize a LiveStream snapshot.
 * Returns null if the snapshot is invalid.
 */
const normalizeStreamSnapshot = (snapshot: PersistedStreamSnapshot): LiveStream | null => {
  // Validate required fields - appId and appName are required for display
  if (!snapshot || !snapshot.appId || !snapshot.appName) {
    return null;
  }
  // Must have either frames or streamId to be useful
  if (!snapshot.streamId && (!snapshot.frames || snapshot.frames.length === 0)) {
    return null;
  }
  return snapshot;
};

const isScopedRemoteChatRoute = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  return (
    isRemoteAccessPagePath(window.location?.pathname ?? '') ||
    Boolean(useRemoteScopeStore.getState().deviceId)
  );
};

const isScopedRemoteChatReady = (): boolean => {
  if (!isScopedRemoteChatRoute()) {
    return false;
  }
  return useRemoteScopeStore.getState().authReady === true;
};

const hasOptimisticScopedRemoteChatAuth = (): boolean => {
  if (!isScopedRemoteChatRoute()) {
    return false;
  }
  return (
    isScopedRemoteChatReady() ||
    isRemoteAccessAuthReady() ||
    Boolean(getRemoteSessionToken()) ||
    Boolean(getRemoteSessionId())
  );
};

const shouldBypassWorkspaceSessionValidation = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const hostname = window.location.hostname.trim().toLowerCase();
  const isLoopbackHost =
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.endsWith('.localhost') ||
    hostname === 'aglit.test' ||
    hostname.endsWith('.aglit.test') ||
    hostname === 'aglit.app' ||
    hostname.endsWith('.aglit.app');
  const localRoute = useRemoteRouteStore.getState();
  if (
    isPrivateNativeRuntimeView() &&
    localRoute.deviceId === null &&
    localRoute.view === 'chat' &&
    Boolean(localRoute.sessionId?.trim())
  ) {
    // The qualified native runtime authenticates each local chat read/action
    // through its private bridge rather than the remote-browser session gate.
    return true;
  }
  if (
    isElectronDesktopContext() &&
    isLoopbackHost &&
    localRoute.view === 'chat' &&
    Boolean(localRoute.sessionId?.trim())
  ) {
    // The local Electron renderer and localhost API share the same trusted desktop
    // runtime. Do not require the remote-browser session gate for a local chat route.
    return true;
  }

  if (!isScopedRemoteChatRoute()) {
    return false;
  }

  const matchedRemoteRoute = matchRemoteRoute(window.location.pathname ?? '');
  const hasConcreteSessionRoute = Boolean(matchedRemoteRoute.sessionId);

  if (hasConcreteSessionRoute && isLoopbackHost) {
    return true;
  }

  // Local vanity/device remote-access routes already bootstrap scoped auth through the
  // remote-access runtime. Re-running the legacy RemoteChatPage auth gate here
  // causes false 401/403 states, "Failed to load", and sign-in prompts while the
  // real session history is still hydrating successfully through the proxy.
  return hasConcreteSessionRoute && isScopedRemoteChatReady();
};

const shouldLogRemoteChatDebug = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  const hostname = window.location.hostname.trim().toLowerCase();
  return hostname === 'localhost' || hostname === '127.0.0.1';
};

const logRemoteChatDebug = (event: string, payload: Record<string, unknown>): void => {
  if (!shouldLogRemoteChatDebug()) {
    return;
  }
  console.log(`[RemoteChatDebug] ${event}`, payload);
};


interface TwoFactorChallengePayload {
  challengeId: string;
  deviceLabel: string;
  userAgentSummary: string | null;
  createdAt: string;
  expiresAt: string;
}

const TWO_FACTOR_CODE_LENGTH = 6;
const SESSION_VALIDATION_TRANSIENT_STATUSES = new Set([
  0, 408, 425, 429, 500, 502, 503, 504, 522, 523, 524, 525, 530,
]);
const HTML_DOCUMENT_PREFIX_RE = /^\s*<(?:!doctype\s+html|html\b)/i;
const USER_MODE_MAX_AUTO_RETRIES = 6;
const PUBLIC_MODE_MAX_AUTO_RETRIES = 12;
const REMOTE_CHAT_CACHE_VERSION = 2;
const REMOTE_CHAT_CACHE_KEY_PREFIX = 'aglit:remote-chat-cache:v1';
const REMOTE_CHAT_CACHE_MAX_MESSAGES = 40;
const REMOTE_CHAT_CACHE_MAX_STRING_LENGTH = 2000;
const REMOTE_CHAT_CACHE_MAX_ARRAY_ITEMS = 12;
const REMOTE_CHAT_CACHE_MAX_OBJECT_KEYS = 20;
const REMOTE_CHAT_CACHE_MAX_DEPTH = 3;
const DESKTOP_RESTART_NOTICE = 'Desktop app disconnected. Reconnecting automatically...';
const DESKTOP_RESTART_ERROR =
  'Desktop app appears to have restarted or crashed. Open the desktop app again, then retry.';
const DESKTOP_RECONNECT_NOTICE =
  'Desktop app temporarily unavailable. Reconnecting automatically...';
const RECONNECTABLE_AUTH_REASONS = new Set([
  'challenge_required',
  'missing_session',
  'invalid_session',
  'tunnel_unreachable',
  'signature_required',
  'signing_key_missing',
  'no_signing_key',
  'invalid_signature',
  'signature_expired',
  'invalid_timestamp',
  'nonce_reused',
]);
const REMOTE_ENCRYPTION_REPAIR_REASONS = new Set([
  'no_encryption_key',
  'encryption_required',
  'client_key_mismatch',
  'e2e_decrypt_failed',
]);
const MAX_RECONNECTABLE_AUTH_RETRIES = 4;

interface RemoteChatCachedState {
  version: number;
  scope: 'user' | 'public';
  savedAt: number;
  employeeId: string | null;
  sessionId: string | null;
  chatMode: ChatUIMode;
  agent: ApiAgent | null;
  config: RemoteChatConfigPayload | null;
  initialSessionSnapshot: SessionConversation | null;
}

const buildRemoteChatCacheKey = (
  scope: 'user' | 'public',
  employeeId: string | null,
  sessionId: string | null
): string => {
  const normalizedAgent =
    typeof employeeId === 'string' && employeeId.trim().length > 0 ? employeeId : 'any';
  const normalizedSession =
    typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId : 'latest';
  return `${REMOTE_CHAT_CACHE_KEY_PREFIX}:${scope}:${normalizedAgent}:${normalizedSession}`;
};

const sanitizeConfigForCache = (
  config: RemoteChatConfigPayload | null
): RemoteChatConfigPayload | null => {
  if (!config) {
    return null;
  }
  return {
    preferences: config.preferences,
    initialMessage: config.initialMessage ?? null,
    customThemeCss: config.customThemeCss ?? null,
    requireApiKey: config.requireApiKey,
    authMode: config.authMode,
    allowedEmailPatterns: config.allowedEmailPatterns,
    activeSessionId: config.activeSessionId ?? null,
    defaultVoiceMode: config.defaultVoiceMode,
  };
};

const sanitizeConversationForCache = (
  conversation: SessionConversation | null
): SessionConversation | null => {
  if (!conversation) {
    return null;
  }

  const sanitizeStringForCache = (value: unknown): string => {
    if (typeof value !== 'string') {
      return '';
    }
    return value.length > REMOTE_CHAT_CACHE_MAX_STRING_LENGTH
      ? `${value.slice(0, REMOTE_CHAT_CACHE_MAX_STRING_LENGTH)}...`
      : value;
  };

  const sanitizeValueForCache = (value: unknown, depth = 0): unknown => {
    if (
      value == null ||
      typeof value === 'boolean' ||
      typeof value === 'number' ||
      typeof value === 'bigint'
    ) {
      return value;
    }
    if (typeof value === 'string') {
      return sanitizeStringForCache(value);
    }
    if (value instanceof Date) {
      return value;
    }
    if (depth >= REMOTE_CHAT_CACHE_MAX_DEPTH) {
      return undefined;
    }
    if (Array.isArray(value)) {
      return value
        .slice(-REMOTE_CHAT_CACHE_MAX_ARRAY_ITEMS)
        .map(item => sanitizeValueForCache(item, depth + 1))
        .filter(item => item !== undefined);
    }
    if (typeof value === 'object') {
      const entries = Object.entries(value as Record<string, unknown>).filter(
        ([key]) =>
          key !== 'fullToolData' &&
          key !== 'filePath' &&
          key !== 'recordings' &&
          key !== 'liveStreamSnapshots' &&
          key !== 'rawContent'
      );
      const sanitizedEntries = entries
        .slice(0, REMOTE_CHAT_CACHE_MAX_OBJECT_KEYS)
        .map(([key, entryValue]) => [key, sanitizeValueForCache(entryValue, depth + 1)] as const)
        .filter(([, entryValue]) => entryValue !== undefined);
      return Object.fromEntries(sanitizedEntries);
    }
    return undefined;
  };

  const sanitizedMessages = Array.isArray(conversation.messages)
    ? conversation.messages.slice(-REMOTE_CHAT_CACHE_MAX_MESSAGES).map(message => ({
        ...message,
        content: sanitizeStringForCache(message.content),
        attachments: Array.isArray(message.attachments)
          ? message.attachments.slice(-6).map(attachment => ({
              ...attachment,
              name: sanitizeStringForCache(attachment.name),
              sessionAssetUri:
                typeof attachment.sessionAssetUri === 'string'
                  ? sanitizeStringForCache(attachment.sessionAssetUri)
                  : attachment.sessionAssetUri,
              url:
                typeof attachment.url === 'string'
                  ? sanitizeStringForCache(attachment.url)
                  : attachment.url,
              relativePath:
                typeof attachment.relativePath === 'string'
                  ? sanitizeStringForCache(attachment.relativePath)
                  : attachment.relativePath,
              localUri: null,
            }))
          : undefined,
        metadata: sanitizeValueForCache(message.metadata) as Record<string, unknown> | undefined,
      }))
    : [];

  // Tool execution history and approval state are too volatile for remote-page cache.
  // Restoring them creates stale approval/tool UI before live session state hydrates.
  const sanitizedToolExecutions: SessionConversation['toolExecutions'] = [];
  const sanitizedSessionContext = {
    ...((sanitizeValueForCache(conversation.sessionContext) ??
      {}) as SessionConversation['sessionContext']),
    hasPendingApproval: false,
  };

  return {
    id: conversation.id,
    employeeId: conversation.employeeId,
    agentName: sanitizeStringForCache(
      normalizeRemoteAgentDisplayName(conversation.agentName) ?? conversation.agentName
    ),
    sessionPath: '',
    startTime: conversation.startTime,
    lastActivity: conversation.lastActivity,
    title: sanitizeStringForCache(conversation.title),
    messages: sanitizedMessages,
    toolExecutions: sanitizedToolExecutions,
    pausedAction: null,
    sessionContext: sanitizedSessionContext,
    bugs: sanitizeValueForCache(conversation.bugs) as SessionConversation['bugs'],
  };
};

const isPlaceholderConversationSnapshot = (
  conversation: SessionConversation | null | undefined
): boolean =>
  (conversation?.sessionContext as { __aglitPlaceholderSnapshot?: boolean } | undefined)
    ?.__aglitPlaceholderSnapshot === true;

const isStorageQuotaError = (error: unknown): boolean => {
  if (!error) {
    return false;
  }
  const message =
    error instanceof Error ? error.message : typeof error === 'string' ? error : String(error);
  return /quota/i.test(message) || /storage/i.test(message) || /exceeded/i.test(message);
};

const clearRemoteChatCache = (storage: Storage) => {
  const keysToDelete: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (typeof key === 'string' && key.startsWith(REMOTE_CHAT_CACHE_KEY_PREFIX)) {
      keysToDelete.push(key);
    }
  }
  keysToDelete.forEach(key => storage.removeItem(key));
};

const buildSessionPlaceholderSnapshot = (
  sessionId: string,
  employeeId: string,
  agentName: string | null,
  previous: SessionConversation | null
): SessionConversation => {
  const now = new Date();
  const startTime = previous?.startTime ? new Date(previous.startTime) : now;
  const lastActivity = previous?.lastActivity ? new Date(previous.lastActivity) : startTime;
  return {
    id: sessionId,
    employeeId,
    agentName:
      previous?.agentName ||
      normalizeRemoteAgentDisplayName(agentName) ||
      normalizeRemoteAgentDisplayName(employeeId) ||
      employeeId,
    sessionPath: previous?.sessionPath || '',
    startTime,
    lastActivity,
    title: previous?.title || '',
    messages: Array.isArray(previous?.messages) ? previous.messages : [],
    toolExecutions: Array.isArray(previous?.toolExecutions) ? previous.toolExecutions : [],
    pausedAction: previous?.pausedAction ?? null,
    sessionContext: {
      ...(previous?.sessionContext ?? {}),
      // Even when it carries the last painted transcript, this snapshot is only a reconnect
      // placeholder. Keeping the marker truthful prevents cached rows from being mistaken for a
      // fresh server hydrate and written back as authoritative state.
      __aglitPlaceholderSnapshot: true,
    },
    ...(previous?.liveStreamSnapshots ? { liveStreamSnapshots: previous.liveStreamSnapshots } : {}),
    ...(previous?.bugs ? { bugs: previous.bugs } : {}),
  };
};

const isOriginUnregisteredMessage = (...parts: Array<string | null | undefined>): boolean => {
  return parts.some(part => {
    if (typeof part !== 'string') {
      return false;
    }
    const normalized = part.toLowerCase();
    return normalized.includes('origin') && normalized.includes('unregistered');
  });
};

const isHtmlDocumentPayload = (value: string | null | undefined): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  return HTML_DOCUMENT_PREFIX_RE.test(value.trim());
};

const sanitizeRemoteErrorMessage = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed || isHtmlDocumentPayload(trimmed)) {
    return null;
  }
  // Keep transient proxy errors concise in small mobile layouts.
  return trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
};

const mapPlatformLabel = (platform: string): string | null => {
  const value = platform.toLowerCase();
  if (value.includes('mac')) return 'Mac';
  if (value.includes('win')) return 'Windows';
  if (value.includes('iphone')) return 'iPhone';
  if (value.includes('ipad')) return 'iPad';
  if (value.includes('ipod')) return 'iOS';
  if (value.includes('android')) return 'Android';
  if (value.includes('linux')) return 'Linux';
  if (value.includes('cros')) return 'ChromeOS';
  return platform.trim() || null;
};

const detectBrowserLabel = (userAgent: string): string | null => {
  const value = userAgent.toLowerCase();
  if (/\bedg(?:a|ios)?\//.test(value)) return 'Microsoft Edge';
  if (value.includes('opr/')) return 'Opera';
  if (value.includes('samsungbrowser/')) return 'Samsung Internet';
  if (value.includes('fxios/') || value.includes('firefox/')) return 'Mozilla Firefox';
  if (value.includes('crios/') || value.includes('chrome/')) return 'Google Chrome';
  if (value.includes('safari/')) return 'Safari';
  return null;
};


const readInjectedRemoteChatConfig = (): RemoteChatConfigPayload | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const payload = (window as any).__PUBLIC_CHAT_CONFIG__;
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as RemoteChatConfigPayload)
    : null;
};

const readInjectedEmployeeId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const embeddedTarget = (window as any).__AGLIT_EMBEDDED_CHAT_TARGET__;
  const embeddedTargetEmployeeId =
    embeddedTarget && typeof embeddedTarget === 'object' && !Array.isArray(embeddedTarget)
      ? embeddedTarget.employeeId
      : null;
  if (typeof embeddedTargetEmployeeId === 'string' && embeddedTargetEmployeeId.trim().length > 0) {
    return embeddedTargetEmployeeId.trim();
  }
  const embeddedEmployeeId = (window as any).__AGLIT_EMBEDDED_EMPLOYEE_ID__;
  if (typeof embeddedEmployeeId === 'string' && embeddedEmployeeId.trim().length > 0) {
    return embeddedEmployeeId.trim();
  }
  const metaElement =
    typeof document !== 'undefined'
      ? document.querySelector<HTMLMetaElement>('meta[name="aglit-remote-employee-id"]')
      : null;
  const metaEmployeeId = metaElement?.getAttribute('content') ?? null;
  return typeof metaEmployeeId === 'string' && metaEmployeeId.trim().length > 0
    ? metaEmployeeId.trim()
    : null;
};

const buildDefaultDeviceLabel = (): string => {
  if (detectMobileEmbed()) return 'Aglit Mobile';
  if (isConsoleViewerRequest()) return 'Console viewer';
  if (typeof navigator === 'undefined') {
    return 'Remote Device';
  }

  const userAgent = navigator.userAgent ?? '';
  const platformSource =
    (navigator as any).userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? '';

  const platformLabel =
    typeof platformSource === 'string' && platformSource.trim().length > 0
      ? mapPlatformLabel(platformSource.trim())
      : null;
  const browserLabel = detectBrowserLabel(userAgent);

  return browserLabel ? `Aglit Browser · ${browserLabel}` : platformLabel || 'Remote Device';
};

/**
 * Detect if we're running inside a React Native WebView.
 * This must be computed synchronously to avoid race conditions with error rendering.
 * Checks the actual bridge/injected mobile capabilities only.
 */
const detectMobileEmbed = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }
  // Check for ReactNativeWebView bridge
  const bridge = (window as any).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') {
    return true;
  }
  // Check for explicit mobile flags injected by the native wrapper
  if ((window as any).__AGLIT_MOBILE_CLIENT__ === true) {
    return true;
  }
  if (typeof (window as any).__AGLIT_MOBILE_SIGN_REQUEST__ === 'function') {
    return true;
  }
  return false;
};

const inferRestoredSigningAlgorithm = (
  publicKeyBase64?: string | null
): 'Ed25519' | 'RSA-SHA256' | undefined => {
  if (!publicKeyBase64) {
    return undefined;
  }
  const trimmed = publicKeyBase64.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith('MCowBQYDK2Vw')) {
    return 'Ed25519';
  }
  if (trimmed.startsWith('MIIBIjANBgkq')) {
    return 'RSA-SHA256';
  }
  return undefined;
};

const readEmbeddedInitialSessionSnapshot = (): SessionConversation | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const snapshot = (window as any).__AGLIT_EMBEDDED_INITIAL_SESSION_SNAPSHOT__;
  if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
    return snapshot as SessionConversation;
  }
  return null;
};

const MOBILE_PENDING_NEW_CHAT_LAUNCH_TTL_MS = 120_000;

const readMobilePendingNewChatLaunch = (
  sessionId: string,
  options?: { consume?: boolean }
): {
  sessionId: string;
  employeeId: string | null;
  message: string;
  attachments?: SendMessageAttachmentInput[] | null;
  createdAt: number;
} | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const pending = (window as any).__AGLIT_MOBILE_PENDING_NEW_CHAT_LAUNCH__;
  if (!pending || typeof pending !== 'object' || Array.isArray(pending)) {
    return null;
  }
  const pendingSessionId =
    typeof pending.sessionId === 'string' && pending.sessionId.trim().length > 0
      ? pending.sessionId.trim()
      : null;
  const message =
    typeof pending.message === 'string' && pending.message.trim().length > 0
      ? pending.message.trim()
      : null;
  if (!pendingSessionId || pendingSessionId !== sessionId || !message) {
    return null;
  }
  const createdAt = typeof pending.createdAt === 'number' ? pending.createdAt : Date.now();
  const attachments = Array.isArray(pending.attachments)
    ? (pending.attachments as SendMessageAttachmentInput[])
    : null;
  if (Date.now() - createdAt > MOBILE_PENDING_NEW_CHAT_LAUNCH_TTL_MS) {
    try {
      delete (window as any).__AGLIT_MOBILE_PENDING_NEW_CHAT_LAUNCH__;
    } catch {
      (window as any).__AGLIT_MOBILE_PENDING_NEW_CHAT_LAUNCH__ = null;
    }
    return null;
  }
  if (options?.consume === true) {
    try {
      delete (window as any).__AGLIT_MOBILE_PENDING_NEW_CHAT_LAUNCH__;
    } catch {
      (window as any).__AGLIT_MOBILE_PENDING_NEW_CHAT_LAUNCH__ = null;
    }
  }
  return {
    sessionId: pendingSessionId,
    employeeId:
      typeof pending.employeeId === 'string' && pending.employeeId.trim().length > 0
        ? pending.employeeId.trim()
        : null,
    message,
    attachments,
    createdAt,
  };
};

const consumeMobilePendingNewChatLaunch = (
  sessionId: string
): ReturnType<typeof readMobilePendingNewChatLaunch> =>
  readMobilePendingNewChatLaunch(sessionId, { consume: true });

type MobilePendingSessionReply = {
  id: string;
  responseKey: string | null;
  sessionId: string;
  employeeId: string | null;
  message: string;
  createdAt: number;
};

const MOBILE_PENDING_SESSION_REPLY_TTL_MS = 10 * 60_000;

const readMobilePendingSessionReply = (sessionId: string): MobilePendingSessionReply | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const pending = (window as any).__AGLIT_MOBILE_PENDING_SESSION_REPLY__;
  if (!pending || typeof pending !== 'object' || Array.isArray(pending)) {
    return null;
  }
  const normalizedId = typeof pending.id === 'string' ? pending.id.trim() : '';
  const normalizedSessionId = typeof pending.sessionId === 'string' ? pending.sessionId.trim() : '';
  const message = typeof pending.message === 'string' ? pending.message.trim() : '';
  const createdAt = typeof pending.createdAt === 'number' ? pending.createdAt : Date.now();
  if (
    !normalizedId ||
    normalizedSessionId !== sessionId ||
    !message ||
    Date.now() - createdAt > MOBILE_PENDING_SESSION_REPLY_TTL_MS
  ) {
    return null;
  }
  return {
    id: normalizedId,
    responseKey:
      typeof pending.responseKey === 'string' && pending.responseKey.trim().length > 0
        ? pending.responseKey.trim()
        : null,
    sessionId: normalizedSessionId,
    employeeId:
      typeof pending.employeeId === 'string' && pending.employeeId.trim().length > 0
        ? pending.employeeId.trim()
        : null,
    message,
    createdAt,
  };
};

const clearMobilePendingSessionReply = (replyId: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  const current = (window as any).__AGLIT_MOBILE_PENDING_SESSION_REPLY__;
  if (!current || typeof current !== 'object' || current.id !== replyId) {
    return;
  }
  try {
    delete (window as any).__AGLIT_MOBILE_PENDING_SESSION_REPLY__;
  } catch {
    (window as any).__AGLIT_MOBILE_PENDING_SESSION_REPLY__ = null;
  }
};

const extractChatRouteParams = (
  pathname: string | null | undefined
): { employeeId: string | null; sessionId: string | null } => {
  if (typeof pathname !== 'string' || pathname.trim().length === 0) {
    return { employeeId: null, sessionId: null };
  }
  const route = matchRemoteRoute(pathname);
  return {
    employeeId: route.employeeId,
    sessionId: route.page === 'chat' ? route.sessionId : null,
  };
};

const resolveRemoteChatSurface = (
  search: string | null | undefined
): 'chat' | 'home' | 'new-chat' | 'container' | null => {
  if (typeof search !== 'string') {
    return null;
  }
  const surface = new URLSearchParams(search).get('surface')?.trim().toLowerCase();
  if (
    surface === 'chat' ||
    surface === 'home' ||
    surface === 'new-chat' ||
    surface === 'container'
  ) {
    return surface;
  }
  return null;
};

const normalizeExamplePhrases = (input: unknown): ApiAgent['examplePhrases'] => {
  if (!Array.isArray(input)) {
    return [];
  }

  return input
    .map(entry => {
      if (!entry) return null;
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        return trimmed ? { phrase: trimmed } : null;
      }
      if (
        typeof entry === 'object' &&
        typeof (entry as { phrase?: unknown }).phrase === 'string' &&
        (entry as { phrase: string }).phrase.trim()
      ) {
        const trimmedPhrase = (entry as { phrase: string }).phrase.trim();

        // Preserve tags if they exist
        const rawTags = (entry as { tags?: unknown }).tags;
        if (Array.isArray(rawTags)) {
          const sanitizedTags = rawTags
            .filter((tag): tag is string => typeof tag === 'string')
            .map(tag => tag.trim())
            .filter(Boolean);

          return sanitizedTags.length > 0
            ? { phrase: trimmedPhrase, tags: sanitizedTags }
            : { phrase: trimmedPhrase };
        }

        return { phrase: trimmedPhrase };
      }
      return null;
    })
    .filter((item): item is { phrase: string; tags?: string[] } => Boolean(item?.phrase));
};

const normalizeRemoteAgentDisplayName = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const cleaned = trimmed.replace(/\s*\([^)]*\)\s*$/, '').trim();
  return cleaned || trimmed;
};

const resolveRemoteConversationEmployeeId = (
  _pathname: string,
  explicitEmployeeId: string | null,
  fallbackEmployeeId: string | null
): string | null => {
  const normalizedExplicitEmployeeId = normalizePrimaryAssistantEmployeeId(explicitEmployeeId);
  if (
    typeof normalizedExplicitEmployeeId === 'string' &&
    normalizedExplicitEmployeeId.trim().length > 0
  ) {
    return normalizedExplicitEmployeeId.trim();
  }
  const normalizedFallbackEmployeeId = normalizePrimaryAssistantEmployeeId(fallbackEmployeeId);
  if (
    typeof normalizedFallbackEmployeeId === 'string' &&
    normalizedFallbackEmployeeId.trim().length > 0
  ) {
    return normalizedFallbackEmployeeId.trim();
  }
  return null;
};

const normalizeAgentForRemoteChat = (agent: ApiAgent | null | undefined): ApiAgent | null => {
  if (!agent) {
    return null;
  }
  const raw = agent as ApiAgent & { example_phrases?: unknown };
  const exampleSource = Array.isArray(raw.examplePhrases)
    ? raw.examplePhrases
    : Array.isArray(raw.example_phrases)
      ? raw.example_phrases
      : [];
  return {
    ...agent,
    name: normalizeRemoteAgentDisplayName(agent.name) ?? agent.name,
    examplePhrases: normalizeExamplePhrases(exampleSource),
  };
};

const readRemoteChatTitleParam = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const params = new URLSearchParams(window.location.search);
  return normalizeRemoteAgentDisplayName(params.get('title') ?? params.get('chatTitle'));
};

const normalizeAnalyticsLabel = (
  value: string | null | undefined,
  maxLength = 96
): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return null;
  }
  return collapsed.length > maxLength ? collapsed.slice(0, maxLength) : collapsed;
};

const getAnalyticsElementLabel = (element: HTMLElement): string | null => {
  const directLabel = normalizeAnalyticsLabel(
    element.getAttribute('data-analytics-label') ??
      element.getAttribute('aria-label') ??
      element.getAttribute('title')
  );
  if (directLabel) {
    return directLabel;
  }
  return normalizeAnalyticsLabel(element.textContent);
};

const classifyRemoteChatClickAction = (descriptor: string): string => {
  if (!descriptor) {
    return 'ui_click';
  }
  if (/\b(autopilot)\b/.test(descriptor)) {
    return 'toggle_autopilot_click';
  }
  if (/\b(read[\s_-]?only|agent view user actions|allow agent view)\b/.test(descriptor)) {
    return 'toggle_read_only_click';
  }
  if (/\b(hidden messages|show hidden)\b/.test(descriptor)) {
    return 'toggle_hidden_messages_click';
  }
  if (
    /\b(new|create|start)\b.*\b(chat|conversation)\b/.test(descriptor) ||
    /\bchat\s*new\b/.test(descriptor)
  ) {
    return 'create_chat_click';
  }
  if (/\b(attach|upload)\b.*\b(image|photo|picture)\b/.test(descriptor)) {
    return 'attach_image_click';
  }
  if (/\b(sketch|excalidraw|draw)\b/.test(descriptor)) {
    return 'attach_sketch_click';
  }
  if (/\b(camera|photo capture|capture camera)\b/.test(descriptor)) {
    return 'capture_camera_click';
  }
  if (/\b(attach|upload|paperclip|file)\b/.test(descriptor)) {
    return 'attach_file_click';
  }
  if (/\b(todo|queue|checklist)\b/.test(descriptor)) {
    return 'view_checklist_click';
  }
  if (/\b(history|recent|conversations?)\b/.test(descriptor)) {
    return 'view_chat_history_click';
  }
  if (/\b(voice|speak|microphone|mic)\b/.test(descriptor)) {
    return 'create_voice_chat_click';
  }
  if (/\b(settings?|preferences?|account)\b/.test(descriptor)) {
    return 'open_settings_click';
  }
  if (/\b(model|provider)\b/.test(descriptor)) {
    return 'model_settings_click';
  }
  if (
    /\b(2fa|two[\s-]?factor|one[\s-]?time|otp|verification code|verify|authenticator)\b/.test(
      descriptor
    )
  ) {
    return 'two_factor_click';
  }
  if (/\b(download|app store|play store)\b/.test(descriptor)) {
    return 'download_click';
  }
  if (/\b(delete|remove)\b.*\b(chat|conversation)\b/.test(descriptor)) {
    return 'delete_chat_click';
  }
  if (/\bsend\b/.test(descriptor)) {
    return 'send_message_click';
  }
  return 'ui_click';
};

const getWorkspaceDeviceIdFromAuthPayload = (payload: unknown): string | null => {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  const typedPayload = payload as {
    deviceId?: unknown;
    selectedDeviceId?: unknown;
    availableDevices?: Array<{ deviceId?: unknown }>;
  };
  const explicitDeviceId =
    typeof typedPayload.deviceId === 'string' ? typedPayload.deviceId.trim() : '';
  if (explicitDeviceId) {
    return explicitDeviceId;
  }

  const selectedDeviceId =
    typeof typedPayload.selectedDeviceId === 'string' ? typedPayload.selectedDeviceId.trim() : '';
  if (selectedDeviceId) {
    return selectedDeviceId;
  }

  const availableDevices = Array.isArray(typedPayload.availableDevices)
    ? typedPayload.availableDevices
    : [];
  const normalizedDeviceIds = availableDevices
    .map(entry => (typeof entry?.deviceId === 'string' ? entry.deviceId.trim() : ''))
    .filter((value): value is string => value.length > 0);
  if (normalizedDeviceIds.length === 1) {
    return normalizedDeviceIds[0];
  }

  return null;
};

export type RemoteChatInitialSurface = 'desktop' | 'terminal' | 'file-editor';

interface RemoteChatPageProps {
  /** Local submitted content only; never authorizes history or dispatch. */
  localSubmissionPreview?: React.ReactNode;
  onLocalSubmissionResolved?: () => void;
  initialSurface?: RemoteChatInitialSurface;
  initialSessionContext?: string | null;
  publicStreamSessionIdOverride?: string | null;
  embeddedPanel?: boolean;
  additionalStreamPreview?: React.ReactNode;
  onAvatarMonitorTargetChange?: (target: HTMLElement | null) => void;
  chatParticipants?: MiniChatDescriptor['participants'];
  onEmbeddedClose?: () => void;
  onRequestStreamSelect?: ChatDialogProps['onRequestStreamSelect'];
}

export function RemoteChatPage(props: RemoteChatPageProps = {}) {
  const route = useRemoteRouteStore();
  const scope = useRemoteScopeStore();
  const matchedRoute =
    typeof window === 'undefined' ? null : matchRemoteRoute(window.location.pathname);
  const identifier = matchedRoute?.page === 'chat' ? matchedRoute.sessionId : null;
  // A phone can open its own approval in a new WebView with no roster or
  // history state. Employee links may also name peripherals. Only the admitted
  // native employee and device can supply the missing local transport.
  const phoneDevice = mobileNativeRuntimeDeviceId();
  const selectedDevice = phoneDevice && identifier ? new URLSearchParams(window.location.search).get('deviceId') : null;
  const localChat = phoneDevice && identifier && matchedRoute?.employeeId &&
    matchedRoute.employeeId === mobileNativeRuntimeEmployeeId() &&
    (!selectedDevice || selectedDevice === phoneDevice);
  const deviceId = matchedRoute?.deviceId || route.deviceId ||
    (localChat ? phoneDevice : null) || scope.activeContext?.deviceId || scope.deviceId;
  const savedOwner = useWebChatDockStore(
    state => state.chats.find(chat =>
      chat.sessionId === identifier && chat.deviceId === deviceId
    )?.employeeId ?? null
  );
  // A saved owner is a routing hint only. The fresh scoped read still authorizes history.
  const employeeId = localChat && deviceId === phoneDevice ? matchedRoute.employeeId
    : route.sessionInitEmployeeId || route.employeeId || savedOwner || null;
  const accountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
  const warmRevision = useSyncExternalStore(subscribeWarmChatReads, warmChatReadRevision, warmChatReadRevision);
  const cachedConversation = useSessionConversationStore(state =>
    identifier && deviceId && employeeId
      ? state.getConversation(identifier, { deviceId, employeeId }) : null
  );
  const warmHistory = useMemo(
    () => warmChatHistorySnapshot(accountScopeKey, deviceId, employeeId, identifier, cachedConversation),
    [accountScopeKey, deviceId, employeeId, identifier, cachedConversation, warmRevision]
  );
  const [retryRevision, setRetryRevision] = useState(0);
  const presentationKey = JSON.stringify([
    identifier, deviceId, employeeId, scope.cacheEpoch, accountScopeKey,
    warmChatReadInvalidation(accountScopeKey, deviceId, identifier),
  ]);
  const key = JSON.stringify([presentationKey, retryRevision]);
  const mobilePresentationKey = detectMobileEmbed() ? presentationKey : undefined;
  const authorizedHistory = useRef<{
    key: string;
    snapshot: AuthorizedChatHistorySnapshot;
  } | null>(null);
  const historyGeneration = useRef(0);
  const activeReadKey = useRef(key);
  // The same chat for the same account, with no access revocation in between. A
  // reconnect (the computer restarting for an update, a retry) changes `key` but
  // not this, so the history authorized just before stays on screen, with the
  // draft being typed, until the fresh read replaces it or fails.
  const historyIdentity = JSON.stringify([
    identifier, deviceId, accountScopeKey, warmChatReadInvalidation(accountScopeKey, deviceId, identifier),
  ]);
  const lastGoodHistory = useRef<{ identity: string; snapshot: AuthorizedChatHistorySnapshot } | null>(null);
  const activeHistoryIdentity = useRef(historyIdentity);
  if (activeHistoryIdentity.current !== historyIdentity) {
    activeHistoryIdentity.current = historyIdentity;
    lastGoodHistory.current = null;
  } else if (activeReadKey.current !== key && authorizedHistory.current) {
    lastGoodHistory.current = { identity: historyIdentity, snapshot: authorizedHistory.current.snapshot };
  }
  if (activeReadKey.current !== key) {
    activeReadKey.current = key;
    historyGeneration.current += 1;
    authorizedHistory.current = null;
  }
  const hasLocalSubmission = Boolean(props.localSubmissionPreview);
  // Why a handed-off chat could not be opened, for this read generation only.
  const unreachableHandoff = useRef<{ key: string; error: HandoffUnreachableError } | null>(null);
  const resolveTarget = useCallback(async () => {
    if (!identifier || !deviceId) return null;
    const generation = ++historyGeneration.current;
    const authorizedOwners = new Map<string, string>();
    if (unreachableHandoff.current?.key === key) unreachableHandoff.current = null;
    const target = await resolveChatRouteTarget(
      identifier,
      { deviceId, employeeId },
      {
        readSession: (sessionId, targetScope) =>
          readChatRouteSession(getRuntimeAPI(), sessionId, targetScope, {
            account: accountScopeKey,
            skipPersistedSnapshot: hasLocalSubmission,
            cachedConversation: useSessionConversationStore
              .getState()
              .getConversation(sessionId, targetScope),
            onAuthorized: snapshot => {
              if (
                mobilePresentationKey !== undefined && snapshot.offline &&
                !warmChatHistorySnapshot(accountScopeKey, targetScope.deviceId,
                  targetScope.employeeId, sessionId, snapshot.conversation)
              ) return;
              authorizedOwners.set(
                JSON.stringify([targetScope.deviceId, sessionId]),
                snapshot.conversation.employeeId
              );
              if (
                historyGeneration.current === generation &&
                useWebChatDockStore.getState().accountScopeKey === accountScopeKey
              ) {
                authorizedHistory.current = { key, snapshot };
              }
            },
          }),
        findTasks: async (search, targetScope) => {
          const { readChatRouteTasks } = await import('../utils/readChatRouteTasks');
          return readChatRouteTasks(search, targetScope);
        },
      }
    ).catch(error => {
      if (!(error instanceof HandoffUnreachableError)) throw error;
      unreachableHandoff.current = { key, error };
      // Transient holder outages still retry; a refusal settles as unavailable.
      if (error.status === undefined || [500, 502, 503, 504].includes(error.status)) throw error;
      return null;
    });
    if (!target) return null;
    const resolvedEmployeeId = authorizedOwners.get(
      JSON.stringify([target.deviceId, target.sessionId])
    );
    // The selected employee and saved owner are hints, never the conversation owner.
    // Commit only the owner returned by the fresh authenticated history read.
    return resolvedEmployeeId ? { ...target, employeeId: resolvedEmployeeId } : null;
  }, [identifier, deviceId, employeeId, key, accountScopeKey, hasLocalSubmission, mobilePresentationKey]);
  const applyTarget = useCallback(
    (target: import('../utils/chatRouteTarget').ChatRouteTarget) => {
      if (
        target.sessionId !== identifier ||
        target.deviceId !== deviceId ||
        route.deviceId !== target.deviceId ||
        route.employeeId !== target.employeeId ||
        route.sessionInitEmployeeId !== target.employeeId
      ) {
        route.replaceRoute({ sessionId: target.sessionId, deviceId: target.deviceId, employeeId: target.employeeId,
          view: 'chat', sessionInitEmployeeId: target.employeeId });
      }
    },
    [identifier, deviceId, route.deviceId, route.employeeId, route.sessionInitEmployeeId, route.replaceRoute]
  );
  const resolution = useChatRouteTarget(
    key,
    Boolean(identifier && deviceId),
    resolveTarget,
    applyTarget,
    !scope.authReady
  );

  useEffect(() => {
    if (resolution !== 'loading' && authorizedHistory.current?.key === key) {
      props.onLocalSubmissionResolved?.();
    }
  }, [resolution, key, props.onLocalSubmissionResolved]);

  const currentHistory = authorizedHistory.current?.key === key ? authorizedHistory.current.snapshot : null;
  const retainable = (history: AuthorizedChatHistorySnapshot | null | undefined) => Boolean(
    accountScopeKey && history &&
    history.conversation.id === identifier &&
    history.conversation.employeeId === employeeId &&
    history.conversation.sessionContext?.deviceId === deviceId &&
    history.conversation.messages.length > 0);
  const lastGood = lastGoodHistory.current?.identity === historyIdentity ? lastGoodHistory.current.snapshot : null;
  const retainedHistory = retainable(currentHistory) ? currentHistory
    : retainable(lastGood) ? lastGood : warmHistory;

  if (identifier) {
    if (resolution === 'loading' && !retainedHistory && scope.authReady && props.localSubmissionPreview)
      return <>{props.localSubmissionPreview}</>;
    if (resolution === 'loading' && !retainedHistory) return (
      <RemoteChatLoadingState key={key} onRetry={() => setRetryRevision(value => value + 1)} />
    );
    if (resolution === 'unavailable') {
      const handoff = unreachableHandoff.current?.key === key ? unreachableHandoff.current.error : null;
      const message = handoff ? describeUnreachableHandoff(handoff, id => (peekRemoteDeviceInventory() as {
        devices?: Array<{ deviceId: string; deviceName: string }> } | null | undefined)?.devices
        ?.find(device => device.deviceId === id)?.deviceName) : undefined;
      return (
        <RemoteChatLoadingState unavailable message={message} onRetry={() => setRetryRevision(value => value + 1)} />
      );
    }
  }
  // A handed-off chat this browser reads through a teammate computer: show the whole
  // task conversation read-only. The interactive page would try to pair with the holder.
  const relayedConversation = (resolution === 'loading' ? retainedHistory : currentHistory)?.conversation;
  if (identifier && isHandoffRelayed(deviceId, identifier) && relayedConversation?.id === identifier &&
      relayedConversation.sessionContext?.deviceId === deviceId)
    return <HandoffRelayedChatView key={key} conversation={relayedConversation} />;
  return (
    <ResolvedRemoteChatPage
      key={mobilePresentationKey}
      {...props}
      routeHistory={resolution === 'loading' ? retainedHistory : currentHistory}
    />
  );
}

function ResolvedRemoteChatPage({
  initialSurface,
  initialSessionContext = null,
  publicStreamSessionIdOverride = null,
  embeddedPanel = false,
  additionalStreamPreview,
  onAvatarMonitorTargetChange,
  chatParticipants,
  onEmbeddedClose,
  onRequestStreamSelect,
  routeHistory = null,
}: RemoteChatPageProps & { routeHistory?: AuthorizedChatHistorySnapshot | null } = {}) {
  // This receipt exists only after the route's fresh authenticated, device-scoped read.
  // It authorizes showing history while the mutable native transport finishes switching.
  const hasAuthorizedRouteHistory = Boolean(routeHistory);
  const { t } = useTypedTranslation();
  const nativeAgent = useContext(NativeRuntimeAgentContext);
  const remoteRouteDeviceId = useRemoteRouteStore(state => state.deviceId);
  const remoteRouteView = useRemoteRouteStore(state => state.view);
  const resolveChatMode = (): 'user' | 'public' => {
    if (typeof window === 'undefined') {
      return 'public';
    }

    const path = window.location?.pathname ?? '';
    if (remoteRouteDeviceId) {
      return 'user';
    }

    const runtime = getRemoteRuntime();
    if (hasRemoteWorkspaceContext(runtime) || isUserRemoteRuntime(runtime)) {
      return 'user';
    }
    if (runtime.enabled) {
      return 'public';
    }
    if (isRemoteChatPagePath(path)) {
      return 'public';
    }
    if (isRemoteAccessPagePath(path)) {
      return 'public';
    }

    return 'public';
  };
  const [agent, setAgent] = useState<ApiAgent | null>(null);
  const [isInitializing, setIsInitializing] = useState(() =>
    !hasAuthorizedRouteHistory && !hasOptimisticScopedRemoteChatAuth());
  const [hasCompletedInitialAuthValidation, setHasCompletedInitialAuthValidation] = useState(() =>
    hasAuthorizedRouteHistory || hasOptimisticScopedRemoteChatAuth()
  );
  const [error, setError] = useState<string | null>(null);
  const [, setConnectionNotice] = useState<string | null>(null);
  const [urlRewriteRevision, setUrlRewriteRevision] = useState(0);

  // Loading screen transition state
  const readyEventDispatchedRef = useRef(false);
  const [employeeId, setEmployeeId] = useState<string | null>(() =>
    (isMobileNativeRuntimeView() ? nativeAgent?.id : null) ?? readInjectedEmployeeId());
  const [isAuthenticated, setIsAuthenticated] = useState(() =>
    hasAuthorizedRouteHistory || hasOptimisticScopedRemoteChatAuth());
  const [showLoginDialog, setShowLoginDialog] = useState(false);
  const [streamPreferencesOverride, setStreamPreferencesOverride] = useState<{
    browser?: boolean;
    app?: boolean;
    desktop?: boolean;
    terminal?: boolean;
    hideToolUse?: boolean;
  } | null>(null);
  const [persistedSnapshotConfig, setPersistedSnapshotConfig] =
    useState<RemoteChatConfigPayload | null>(() => readInjectedRemoteChatConfig());
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const remoteRouteSessionId = useRemoteRouteStore(state => state.sessionId);
  const dockChats = useWebChatDockStore(state => state.chats);
  const remoteRouteEmployeeId = useRemoteRouteStore(state => state.employeeId);
  const remoteRouteSessionInitEmployeeId = useRemoteRouteStore(state => state.sessionInitEmployeeId);
  const replaceRemoteRoute = useRemoteRouteStore(state => state.replaceRoute);
  const [isMobileEmbed, setIsMobileEmbed] = useState(detectMobileEmbed);
  const [requiresTwoFactor, setRequiresTwoFactor] = useState(false);
  const [twoFactorChallenge, setTwoFactorChallenge] = useState<TwoFactorChallengePayload | null>(
    null
  );
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorError, setTwoFactorError] = useState<string | null>(null);
  const [verifyingTwoFactor, setVerifyingTwoFactor] = useState(false);
  const [twoFactorDeviceLabel, setTwoFactorDeviceLabel] = useState<string>(() =>
    buildDefaultDeviceLabel()
  );
  const clientInstanceIdRef = useRef<string>(getRemoteSessionClientId());
  const deviceLabelRef = useRef(twoFactorDeviceLabel);
  const isAuthenticatedRef = useRef(isAuthenticated);
  const requiresTwoFactorRef = useRef(requiresTwoFactor);
  const retryTimerRef = useRef<number | null>(null);
  const validationRetryAttemptRef = useRef(0);
  const reconnectableAuthRetryRef = useRef(0);
  const validationInFlightRef = useRef(false);
  const validationLastStartedAtRef = useRef(0);
  const lastSuccessfulWorkspaceValidationRef = useRef<{
    sessionId: string | null;
    at: number;
  } | null>(null);
  const activeSessions = useSessionStreamingStore(state => state.activeSessions);
  const appendConversationMessage = useSessionConversationStore(state => state.appendMessage);
  const pendingRemoteNewChatLaunchSessionIdRef = useRef<string | null>(null);
  const pendingRemoteNewChatLaunchRetryAttemptsRef = useRef<Map<string, number>>(new Map());
  const pendingRemoteNewChatLaunchRetryTimersRef = useRef<Map<string, number>>(new Map());
  const mobileSessionReplyInFlightIdsRef = useRef<Set<string>>(new Set());
  const handledMobileSessionReplyIdsRef = useRef<Set<string>>(new Set());
  const [processingRemoteNewChatLaunchSessionId, setProcessingRemoteNewChatLaunchSessionId] =
    useState<string | null>(null);
  const [remoteNewChatLaunchGateVersion, setRemoteNewChatLaunchGateVersion] = useState(0);
  const sessionStatusRef = useRef<Record<string, string | undefined>>({});
  const sessionThumbnailRef = useRef<Record<string, string | null | undefined>>({});
  const [forkSessionId, setForkSessionId] = useState<string | null>(null);
  const hasExplicitForkParamRef = useRef(false);
  const hasExplicitModeParamRef = useRef(false);
  const hasParsedInitialUrlParamsRef = useRef(false);
  // Parse a concrete route synchronously on the first render. Waiting for the URL effect leaves
  // one render where ChatDialog receives sessionId=null, creates a throwaway chat, starts its
  // desktop stream, and keeps polling that hidden session after the real route hydrates.
  const initialRouteSessionId = (() => {
    const storeSessionId =
      typeof remoteRouteSessionId === 'string' ? remoteRouteSessionId.trim() : '';
    if (typeof window === 'undefined') {
      return storeSessionId || null;
    }
    return resolveRemoteChatSessionId({
      pathname: window.location.pathname,
      storedSessionId: storeSessionId,
    });
  })();
  const [sessionIdParam, setSessionIdParam] = useState<string | null>(initialRouteSessionId);
  const launchAccountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
  const pendingLaunchState = useRemoteNewChatLaunchStore(
    state => state.pendingBySessionId[sessionIdParam?.trim() || '']
  );

  // Only an authenticated response for this exact route may fill a missing owner.
  const [hydratedConversationIdentity, setHydratedConversationIdentity] = useState<{
    sessionId: string;
    employeeId: string;
    deviceId: string;
  } | null>(null);
  const authorizedRouteConversation = routeHistory?.conversation;
  const authorizedRouteEmployeeId =
    authorizedRouteConversation?.id === sessionIdParam &&
    authorizedRouteConversation.sessionContext?.deviceId === remoteRouteDeviceId
      ? authorizedRouteConversation.employeeId
      : null;
  const authenticatedScopeEmployeeId = authorizedRouteEmployeeId || resolveAuthenticatedConversationEmployeeId(
    remoteResolvedContext,
    remoteRouteDeviceId,
    {
      sessionId: sessionIdParam,
      descriptor:
        hydratedConversationIdentity?.sessionId === sessionIdParam &&
        hydratedConversationIdentity.deviceId === remoteRouteDeviceId
          ? hydratedConversationIdentity
          : dockChats.find(
              chat =>
                chat.sessionId === sessionIdParam &&
                chat.deviceId === remoteRouteDeviceId
            ),
    }
  );
  const implicitRouteDockMatches = remoteRouteDeviceId || !authenticatedScopeEmployeeId
    ? []
    : dockChats.filter(chat =>
        chat.sessionId === sessionIdParam && chat.employeeId === authenticatedScopeEmployeeId
      );
  const routeConversationDeviceId = remoteRouteDeviceId ?? (implicitRouteDockMatches.length === 1
    ? implicitRouteDockMatches[0]?.deviceId
    : undefined);
  const sessionConversation = useSessionConversationStore(state =>
    sessionIdParam && authenticatedScopeEmployeeId
      ? selectScopedConversation(state.conversations, sessionIdParam, {
          deviceId: routeConversationDeviceId,
          employeeId: authenticatedScopeEmployeeId,
        })
      : undefined
  );
  const readPageConversation = useCallback(
    (id: string) => {
      if (remoteRouteDeviceId) {
        if (!authenticatedScopeEmployeeId) return null;
        return useSessionConversationStore.getState().getConversation(id, {
          deviceId: remoteRouteDeviceId,
          employeeId: authenticatedScopeEmployeeId,
        });
      }
      return useSessionConversationStore.getState().getConversation(id);
    },
    [remoteRouteDeviceId, authenticatedScopeEmployeeId]
  );
  const [floatingChatViewport, setFloatingChatViewport] = useState(
    () => typeof window !== 'undefined' && isFloatingChatViewport(window)
  );
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const updateViewport = () => setFloatingChatViewport(isFloatingChatViewport(window));
    updateViewport();
    window.addEventListener('resize', updateViewport);
    return () => window.removeEventListener('resize', updateViewport);
  }, []);
  const [initialSessionSnapshot, setInitialSessionSnapshot] = useState<SessionConversation | null>(
    () => {
      const snapshot = readEmbeddedInitialSessionSnapshot();
      if (!initialRouteSessionId) {
        return snapshot;
      }
      if (
        snapshot?.id === initialRouteSessionId &&
        (!remoteRouteDeviceId ||
          (authenticatedScopeEmployeeId &&
            selectScopedConversation({ [snapshot.id]: snapshot }, snapshot.id, {
              deviceId: remoteRouteDeviceId,
              employeeId: authenticatedScopeEmployeeId,
            })))
      ) {
        return snapshot;
      }
      const cached = readPageConversation(initialRouteSessionId);
      if (cached?.id === initialRouteSessionId) {
        return cached;
      }
      return null;
    }
  );
  const compactDockChat = useMemo<MiniChatDescriptor | null>(() => {
    const sessionId = sessionIdParam?.trim();
    if (!sessionId) {
      return null;
    }
    // Native history hydrates through the page snapshot before the shared store.
    // Use that same scoped receipt so the compact header survives hydration.
    const snapshotConversation = initialSessionSnapshot?.id === sessionId
      ? remoteRouteDeviceId
        ? authenticatedScopeEmployeeId
          ? selectScopedConversation({ [sessionId]: initialSessionSnapshot }, sessionId, {
              deviceId: remoteRouteDeviceId,
              employeeId: authenticatedScopeEmployeeId,
            })
          : undefined
        : initialSessionSnapshot
      : undefined;
    const conversationRecord = sessionConversation ?? snapshotConversation ??
      (authorizedRouteEmployeeId ? authorizedRouteConversation : undefined);
    const taskId = resolveSessionTaskId(conversationRecord) || null;
    const ticketLabel = ticketLabelFromSession(conversationRecord?.sessionContext);
    const requestedByEmail = requesterEmailFromSession(conversationRecord?.sessionContext);
    const title = resolveMiniChatTitle(
      conversationRecord?.title,
      conversationRecord?.sessionContext,
      { taskId, messages: conversationRecord?.messages }
    );
    const scopedDockChats = dockChats.filter(
      chat =>
        chat.sessionId === sessionId &&
        chat.employeeId === (authenticatedScopeEmployeeId ?? conversationRecord?.employeeId) &&
        (!remoteRouteDeviceId || chat.deviceId === remoteRouteDeviceId)
    );
    const existing = scopedDockChats.length === 1 ? scopedDockChats[0] : undefined;
    const ownerEmployeeId = existing?.employeeId || (remoteRouteDeviceId
      ? authenticatedScopeEmployeeId
      : conversationRecord?.employeeId);
    if (!ownerEmployeeId) return null;
    const employeeId = ownerEmployeeId;
    const knownParticipantName = [
      agent?.id === employeeId ? agent.name : null,
      nativeAgent?.id === employeeId ? nativeAgent.name : null,
      conversationRecord?.employeeId === employeeId ? conversationRecord.agentName : null,
    ].map(name => name?.trim()).find(name => name && name.toLowerCase() !== 'assistant');
    const savedParticipants = existing?.participants.length ? existing.participants : chatParticipants;
    const participants = savedParticipants?.length ? savedParticipants : [{ id: employeeId, name: 'Assistant' }];
    const resolvedParticipants = !knownParticipantName
      ? participants
      : participants.some(participant => participant.id === employeeId)
        ? participants.map(participant => participant.id === employeeId
          ? { ...participant, name: knownParticipantName }
          : participant)
        : [...participants, { id: employeeId, name: knownParticipantName }];
    if (existing) {
      const cachedTitle = resolveMiniChatTitle(
        existing.title,
        existing.hasExplicitTitle ? { titleSource: 'explicit' } : null
      );
      const displayTitle = title.title && (title.hasExplicitTitle || !cachedTitle.hasExplicitTitle)
        ? title
        : cachedTitle;
      return {
        ...existing,
        ...displayTitle,
        participants: resolvedParticipants,
        deviceId: existing.deviceId ?? mobileNativeRuntimeDeviceId(),
        taskId: existing.taskId?.trim() || taskId,
        ticketLabel: existing.ticketLabel?.trim() || ticketLabel,
        requestedByEmail: existing.requestedByEmail?.trim() || requestedByEmail,
      };
    }
    return {
      sessionId,
      employeeId,
      title: title.title,
      hasExplicitTitle: title.hasExplicitTitle,
      participants: resolvedParticipants,
      taskId,
      ticketLabel,
      requestedByEmail,
      deviceId: remoteRouteDeviceId ?? mobileNativeRuntimeDeviceId(),
      returnView: 'new-chat',
    };
  }, [
    agent?.id,
    agent?.name,
    nativeAgent?.id,
    nativeAgent?.name,
    dockChats,
    chatParticipants,
    authenticatedScopeEmployeeId,
    remoteRouteEmployeeId,
    remoteRouteDeviceId,
    sessionConversation,
    initialSessionSnapshot,
    authorizedRouteConversation,
    authorizedRouteEmployeeId,
    sessionIdParam,
    floatingChatViewport,
  ]);
  const activeChatTitle = compactDockChat?.title?.trim();
  useEffect(() => {
    if (!activeChatTitle) return;
    const previousTitle = document.title;
    const chatDocumentTitle = `${activeChatTitle} · Aglit`;
    document.title = chatDocumentTitle;
    return () => {
      if (document.title === chatDocumentTitle) document.title = previousTitle;
    };
  }, [activeChatTitle]);
  useChatViewedUpdate(compactDockChat);
  useEffect(() => {
    setExpandedMiniChat(compactDockChat);
    return () => clearExpandedMiniChat(compactDockChat);
  }, [compactDockChat]);
  const handleMinimizeCompactChat = useCallback((chat: MiniChatDescriptor) => {
    minimizeMiniChatSession(chat);
  }, []);
  const handleCloseCompactChat = useCallback((chat: MiniChatDescriptor) => {
    leaveMiniChatSession(chat, { close: true });
  }, []);
  // Phones: back steps to the previous app page; opened straight from a link,
  // it returns to the page the chat belongs to (Tasks or Chats).
  const handleBackCompactChat = useCallback((chat: MiniChatDescriptor) => {
    if (canGoBackInApp()) {
      window.history.back();
      return;
    }
    void leaveMiniChatSession(chat);
  }, []);
  const [sessionContextParam, setSessionContextParam] = useState<string | null>(null);
  const [chatModeParam, setChatModeParam] = useState<ChatUIMode>(() =>
    typeof window === 'undefined'
      ? 'text'
      : (normalizeChatModeParam(new URLSearchParams(window.location.search).get('mode')) ?? 'text')
  );
  const pendingScenarioIdRef = useRef<string | null>(null);
  const sessionIdParamRef = useRef<string | null>(initialRouteSessionId);
  const hasObservedChatSessionIdRef = useRef(Boolean(initialRouteSessionId));
  const explicitSessionIdsRef = useRef<Set<string>>(
    new Set(initialRouteSessionId ? [initialRouteSessionId] : [])
  );
  const fetchedEmployeeIdsRef = useRef<Set<string>>(new Set());
  const encryptionRepairAttemptedRef = useRef(false);
  const missingDeviceVerificationRecoveryRef = useRef(false);
  const auditRefreshTriggeredRef = useRef(false);
  const consumedRouteHistoryRef = useRef<AuthorizedChatHistorySnapshot | null>(null);
  const [isInitialSessionSnapshotLoading, setIsInitialSessionSnapshotLoading] = useState(false);
  const [historyRetry, setHistoryRetry] = useState(0);
  const [historyReconnectKey, setHistoryReconnectKey] = useState<string | null>(null);
  const historyRouteKey = JSON.stringify([sessionIdParam, remoteRouteDeviceId]);
  const [isInitialSessionSnapshotReady, setIsInitialSessionSnapshotReady] = useState(true);
  const [initialSessionLoadError, setInitialSessionLoadError] = useState<{
    sessionId: string;
    message: string;
  } | null>(null);
  const cacheHydratedRef = useRef(false);
  // Track whether signing key restoration from React Native is complete
  // This prevents session validation from racing ahead before keys are available
  const [signingKeysRestored, setSigningKeysRestored] = useState(() => {
    // If no keys to restore, consider restoration "complete" immediately
    if (typeof window === 'undefined') return true;
    return !(window as any).__AGLIT_RESTORED_SIGNING_KEYS__;
  });
  const [mobileBridgeReady, setMobileBridgeReady] = useState(() => {
    if (typeof window === 'undefined') return true;
    return !detectMobileEmbed() || (window as any).__AGLIT_MOBILE_BRIDGE_READY__ === true;
  });
  const restoredSigningKeysRef = useRef<{
    publicKeyBase64: string;
    algorithm: 'Ed25519' | 'RSA-SHA256';
  } | null>(null);
  const previousChatModeRef = useRef<ChatUIMode | null>(null);
  const previousLoginDialogRef = useRef(false);
  const previousTwoFactorRef = useRef(false);
  const previousAuthenticatedRef = useRef(false);
  const previousErrorRef = useRef<string | null>(null);
  const lastTrackedTwoFactorLengthRef = useRef(0);
  const lastTrackedSessionIdRef = useRef<string | null>(null);
  const scenarioSessionInitInFlightRef = useRef(false);
  const launchedScenarioKeysRef = useRef<Set<string>>(new Set());

  const launchPendingScenario = useCallback(
    async (sessionId: string | null) => {
      if (!sessionId) {
        return;
      }
      const requestedScenarioId = pendingScenarioIdRef.current;
      if (!requestedScenarioId) {
        return;
      }
      const launchKey = `${sessionId}::${requestedScenarioId}`;
      if (launchedScenarioKeysRef.current.has(launchKey)) {
        pendingScenarioIdRef.current = null;
        return;
      }

      if (!persistedSnapshotConfig) {
        console.log('[RemoteChatPage] Delaying scenario launch until chat config is loaded', {
          requestedScenarioId,
          sessionId,
        });
        return;
      }

      const scenarioSourceAgent = {
        id: agent?.id ?? employeeId ?? '',
        scenarios: Array.isArray(persistedSnapshotConfig.scenarios)
          ? persistedSnapshotConfig.scenarios
          : [],
      } as ApiAgent;
      const { scenario, resolvedId } = findScenarioById(scenarioSourceAgent, requestedScenarioId);
      if (!scenario) {
        const availableScenarios = Array.isArray(agent?.scenarios)
          ? agent.scenarios
              .map(entry => (entry && typeof entry.id === 'string' ? entry.id : null))
              .filter(Boolean)
          : [];
        console.warn('[RemoteChatPage] Pending scenario not found', {
          employeeId: agent?.id || employeeId || null,
          requestedScenarioId,
          resolvedScenarioId: resolvedId,
          candidateScenarioIds: resolveScenarioIdCandidates(requestedScenarioId),
          availableScenarioCount: availableScenarios.length,
          availableScenarioIds: availableScenarios.slice(0, 20),
        });
        return;
      }

      if (resolvedId && resolvedId !== requestedScenarioId) {
        console.log('[RemoteChatPage] Resolved scenario id via alias', {
          requestedScenarioId,
          resolvedScenarioId: resolvedId,
        });
      }

      pendingScenarioIdRef.current = null;
      launchedScenarioKeysRef.current.add(launchKey);

      try {
        appendConversationMessage(sessionId, {
          role: 'user',
          content: `Scenario started: "${scenario.name}"`,
          metadata: { source: 'scenario_status', author: { kind: 'system', id: 'scenario-runtime', displayName: 'Scenario runtime' } },
          timestamp: new Date(),
          clientMessageId: `scenario-started-${sessionId}-${Date.now().toString(36)}`,
          status: 'sent',
        });
      } catch (error) {
        console.warn('[RemoteChatPage] Failed to append scenario started user message:', {
          sessionId,
          scenarioId: scenario.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      try {
        const runtimeApi = getRuntimeAPI();
        await runtimeApi.updateChatTitle(scenario.name, sessionId);
      } catch (error) {
        console.warn('[RemoteChatPage] Failed to update scenario session title:', {
          sessionId,
          scenarioId: scenario.id,
          title: scenario.name,
          error: error instanceof Error ? error.message : String(error),
        });
      }

      console.log('[RemoteChatPage] Running pending scenario', {
        scenarioId: scenario.id,
        scenarioName: scenario.name,
        toolId: scenario.toolId,
      });

      try {
        await runAgentScenario({
          scenario,
          employeeId: agent?.id || employeeId || '',
          sessionId,
          context: sessionContextParam,
        });
      } catch (error) {
        console.error('[RemoteChatPage] Failed to run pending scenario', {
          scenarioId: scenario.id,
          sessionId,
          employeeId: agent?.id || employeeId || '',
          error,
        });
      }

      try {
        const runtimeApi = getRuntimeAPI();
        const launchMessageTemplate =
          typeof (scenario as any).createChatMessage === 'string'
            ? (scenario as any).createChatMessage.trim()
            : '';
        if (launchMessageTemplate.length > 0) {
          const launchEmployeeId = agent?.id || employeeId;
          if (!launchEmployeeId) {
            throw new Error('Agent ID is required to send a scenario launch message');
          }
          const launchMessage = launchMessageTemplate.replace(/\{scenarioName\}/g, scenario.name);
          appendConversationMessage(sessionId, withLocalUserMessageIdentity({
            role: 'user',
            content: launchMessage,
            timestamp: new Date(),
            clientMessageId: `scenario-launch-${sessionId}-${Date.now().toString(36)}`,
            status: 'sent',
          }));
          await runtimeApi.sendMessage(launchMessage, launchEmployeeId, sessionId, {
          });
        }
      } catch (error) {
        console.warn('[RemoteChatPage] Failed to append scenario launch user message:', {
          sessionId,
          scenarioId: scenario.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [agent, employeeId, sessionContextParam, persistedSnapshotConfig, appendConversationMessage]
  );

  const trackRemoteEvent = useCallback(
    (eventName: string, params?: Record<string, unknown>) => {
      const currentPath =
        typeof window !== 'undefined'
          ? `${window.location.pathname}${window.location.search}`
          : '/remote-chat';
      const currentDomain = typeof window !== 'undefined' ? window.location.hostname : null;
      const chatScope = resolveChatMode();
      analyticsService.trackEvent(eventName, {
        chat_scope: chatScope,
        remote_employee_id: employeeId ?? undefined,
        remote_session_id: sessionIdParam ?? undefined,
        current_domain: currentDomain ?? undefined,
        page_path: currentPath,
        ...params,
      });
    },
    [employeeId, sessionIdParam]
  );

  useEffect(() => {
    const path =
      typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}`
        : '/remote-chat';
    analyticsService.trackPageView(path);
    trackRemoteEvent('remote_chat_page_view', { route: path });
  }, [employeeId, sessionIdParam, trackRemoteEvent]);

  useEffect(() => {
    if (!hasParsedInitialUrlParamsRef.current) {
      previousChatModeRef.current = chatModeParam;
      return;
    }
    const previous = previousChatModeRef.current;
    if (previous && previous !== chatModeParam) {
      trackRemoteEvent('remote_chat_mode_change', {
        previous_mode: previous,
        next_mode: chatModeParam,
      });
    }
    previousChatModeRef.current = chatModeParam;
  }, [chatModeParam, trackRemoteEvent]);

  useEffect(() => {
    if (showLoginDialog && !previousLoginDialogRef.current) {
      trackRemoteEvent('remote_chat_login_prompt_shown');
    }
    previousLoginDialogRef.current = showLoginDialog;
  }, [showLoginDialog, trackRemoteEvent]);

  useEffect(() => {
    if (requiresTwoFactor && !previousTwoFactorRef.current) {
      trackRemoteEvent('remote_chat_two_factor_required', {
        has_challenge: twoFactorChallenge ? 1 : 0,
      });

      if (detectMobileEmbed()) {
        try {
          const bridge = (window as any).ReactNativeWebView;
          if (bridge && typeof bridge.postMessage === 'function') {
            bridge.postMessage(
              JSON.stringify({
                type: 'openAnywhereAccessDialog',
                source: 'remote_chat',
                reason: 'challenge_required',
                hasChallenge: Boolean(twoFactorChallenge),
              })
            );
          }
        } catch (error) {
          console.warn('[RemoteChatPage] Failed to request native Anywhere Access dialog', error);
        }
      }
    }
    previousTwoFactorRef.current = requiresTwoFactor;
  }, [requiresTwoFactor, twoFactorChallenge, trackRemoteEvent]);

  useEffect(() => {
    if (isAuthenticated && !previousAuthenticatedRef.current) {
      trackRemoteEvent('remote_chat_authenticated');
    }
    previousAuthenticatedRef.current = isAuthenticated;
  }, [isAuthenticated, trackRemoteEvent]);

  useEffect(() => {
    if (error && error !== previousErrorRef.current) {
      trackRemoteEvent('remote_chat_error', { message: error });
    }
    previousErrorRef.current = error;
  }, [error, trackRemoteEvent]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    const clickHandler = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) {
        return;
      }
      const element = target.closest(
        'button,[role="button"],a,input[type="button"],input[type="submit"]'
      );
      if (!(element instanceof HTMLElement)) {
        return;
      }

      const label = getAnalyticsElementLabel(element);
      const descriptor = `${label ?? ''} ${element.id ?? ''} ${element.className ?? ''}`
        .toLowerCase()
        .trim();
      const action = classifyRemoteChatClickAction(descriptor);
      const href = element instanceof HTMLAnchorElement ? element.getAttribute('href') : null;

      trackRemoteEvent(`remote_chat_${action}`, {
        ui_label: label ?? undefined,
        ui_tag: element.tagName.toLowerCase(),
        ui_role: element.getAttribute('role') ?? undefined,
        ui_element_id: normalizeAnalyticsLabel(element.id ?? '') ?? undefined,
        target_href: normalizeAnalyticsLabel(href) ?? undefined,
      });
    };

    const changeHandler = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLElement)) {
        return;
      }

      if (target instanceof HTMLSelectElement) {
        const label = getAnalyticsElementLabel(target);
        const descriptor = `${label ?? ''} ${target.name ?? ''} ${target.id ?? ''}`.toLowerCase();
        const settingKind = descriptor.includes('model')
          ? 'model'
          : descriptor.includes('provider')
            ? 'provider'
            : descriptor.includes('language')
              ? 'language'
              : 'other';
        trackRemoteEvent('remote_chat_setting_change', {
          setting_kind: settingKind,
          setting_name:
            normalizeAnalyticsLabel(target.name || target.id || label || '') ?? undefined,
          setting_value: normalizeAnalyticsLabel(target.value) ?? undefined,
        });
        if (settingKind === 'model') {
          trackRemoteEvent('remote_chat_model_selected', {
            model_value: normalizeAnalyticsLabel(target.value) ?? undefined,
          });
        } else if (settingKind === 'provider') {
          trackRemoteEvent('remote_chat_provider_selected', {
            provider_value: normalizeAnalyticsLabel(target.value) ?? undefined,
          });
        }
        return;
      }

      if (!(target instanceof HTMLInputElement)) {
        return;
      }

      const descriptor = `${target.name ?? ''} ${target.id ?? ''} ${
        target.getAttribute('aria-label') ?? ''
      }`.toLowerCase();
      if (target.type === 'checkbox' || target.type === 'radio') {
        trackRemoteEvent('remote_chat_setting_change', {
          setting_kind: descriptor.includes('model')
            ? 'model'
            : descriptor.includes('provider')
              ? 'provider'
              : 'toggle',
          setting_name:
            normalizeAnalyticsLabel(
              target.name || target.id || target.getAttribute('aria-label')
            ) ?? undefined,
          checked: target.checked ? 1 : 0,
        });
        if (descriptor.includes('autopilot')) {
          trackRemoteEvent('remote_chat_autopilot_toggle_change', {
            enabled: target.checked ? 1 : 0,
          });
        }
        if (
          descriptor.includes('read only') ||
          descriptor.includes('read_only') ||
          descriptor.includes('agent view user actions')
        ) {
          trackRemoteEvent('remote_chat_read_only_toggle_change', {
            enabled: target.checked ? 1 : 0,
          });
        }
        if (descriptor.includes('hidden messages') || descriptor.includes('show hidden')) {
          trackRemoteEvent('remote_chat_hidden_messages_toggle_change', {
            enabled: target.checked ? 1 : 0,
          });
        }
        return;
      }

      if (target.type === 'file') {
        const fileCount = target.files?.length ?? 0;
        if (fileCount > 0) {
          trackRemoteEvent('remote_chat_attachment_file_selected', {
            file_count: fileCount,
          });
        }
        return;
      }

      if (
        descriptor.includes('2fa') ||
        descriptor.includes('two factor') ||
        descriptor.includes('otp') ||
        descriptor.includes('code')
      ) {
        const digitLength = target.value.replace(/\D/g, '').length;
        if (digitLength > lastTrackedTwoFactorLengthRef.current) {
          lastTrackedTwoFactorLengthRef.current = digitLength;
          trackRemoteEvent('remote_chat_two_factor_input', { code_length: digitLength });
        }
      }
    };

    const keydownHandler = (event: KeyboardEvent) => {
      if (event.key !== 'Enter') {
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLElement)) {
        return;
      }
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        return;
      }
      const descriptor = `${target.name ?? ''} ${target.id ?? ''} ${
        target.getAttribute('aria-label') ?? ''
      } ${target.getAttribute('placeholder') ?? ''}`
        .toLowerCase()
        .trim();
      trackRemoteEvent('remote_chat_enter_key_pressed', {
        field_descriptor: normalizeAnalyticsLabel(descriptor, 120) ?? undefined,
      });
    };

    const submitHandler = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLFormElement)) {
        return;
      }
      const label = normalizeAnalyticsLabel(
        target.getAttribute('aria-label') ?? target.getAttribute('name') ?? target.id
      );
      trackRemoteEvent('remote_chat_form_submit', {
        form_label: label ?? undefined,
      });
    };

    document.addEventListener('click', clickHandler, true);
    document.addEventListener('change', changeHandler, true);
    document.addEventListener('keydown', keydownHandler, true);
    document.addEventListener('submit', submitHandler, true);
    return () => {
      document.removeEventListener('click', clickHandler, true);
      document.removeEventListener('change', changeHandler, true);
      document.removeEventListener('keydown', keydownHandler, true);
      document.removeEventListener('submit', submitHandler, true);
    };
  }, [trackRemoteEvent]);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const html = document.documentElement;
    const previousFontSize = html.style.fontSize;
    const previousTextSizeAdjust = html.style.webkitTextSizeAdjust;
    html.style.fontSize = '16px';
    html.style.webkitTextSizeAdjust = '100%';
    return () => {
      html.style.fontSize = previousFontSize;
      html.style.webkitTextSizeAdjust = previousTextSizeAdjust;
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const html = document.documentElement;
    const body = document.body;
    const previousHtmlBg = html.style.backgroundColor;
    const previousBodyBg = body.style.backgroundColor;
    html.style.backgroundColor = '#fbfbfc';
    body.style.backgroundColor = '#fbfbfc';
    return () => {
      html.style.backgroundColor = previousHtmlBg;
      body.style.backgroundColor = previousBodyBg;
    };
  }, []);

  // Restore signing keys from React Native SecureStore (injected via mobile bridge)
  // This enables cross-reinstall authentication by importing persisted keys
  // Signing keys are device-based - no sessionId required in the key object
  useEffect(() => {
    if (typeof window === 'undefined') {
      setSigningKeysRestored(true);
      return;
    }

    const restoredKeys = (window as any).__AGLIT_RESTORED_SIGNING_KEYS__;
    const restoredSessionId = (window as any).__AGLIT_RESTORED_REMOTE_SESSION_ID__;

    // Restore session ID if available (separate from signing keys)
    if (restoredSessionId && typeof restoredSessionId === 'string') {
      console.log('[RemoteChat] Restoring remote session ID from mobile app');
      setRemoteSessionId(restoredSessionId);
      delete (window as any).__AGLIT_RESTORED_REMOTE_SESSION_ID__;
    }

    if (!restoredKeys) {
      setSigningKeysRestored(true);
      return;
    }

    const { privateKeyBase64, publicKeyBase64 } = restoredKeys;
    const isMobileClient = (window as any).__AGLIT_MOBILE_CLIENT__ === true;
    const hasMobileSigner = typeof (window as any).__AGLIT_MOBILE_SIGN_REQUEST__ === 'function';
    const inferredAlgorithm = inferRestoredSigningAlgorithm(publicKeyBase64);
    const restoredAlgorithm: 'Ed25519' | 'RSA-SHA256' =
      restoredKeys.algorithm === 'RSA-SHA256'
        ? 'RSA-SHA256'
        : restoredKeys.algorithm === 'Ed25519'
          ? 'Ed25519'
          : (inferredAlgorithm ?? 'Ed25519');
    if (!publicKeyBase64) {
      setSigningKeysRestored(true);
      return;
    }

    // Clear the global to prevent duplicate restoration
    delete (window as any).__AGLIT_RESTORED_SIGNING_KEYS__;

    console.log('[RemoteChat] Restoring signing keys from mobile app');

    if (isMobileClient && hasMobileSigner) {
      // On mobile, prefer native signing instead of importing keys into WebView storage.
      restoredSigningKeysRef.current = { publicKeyBase64, algorithm: restoredAlgorithm };
      setSigningKeysRestored(true);
      return;
    }

    if (!privateKeyBase64) {
      restoredSigningKeysRef.current = { publicKeyBase64, algorithm: restoredAlgorithm };
      setSigningKeysRestored(true);
      return;
    }

    // Import and store the keys in IndexedDB for signing operations
    void runtimeAPI
      .importAndStoreSecuritySigningKeyPair(
        'remote-user',
        privateKeyBase64,
        publicKeyBase64,
        restoredAlgorithm
      )
      .then(() => {
        console.log('[RemoteChat] Successfully restored device signing keys');
        restoredSigningKeysRef.current = { publicKeyBase64, algorithm: restoredAlgorithm };
        setSigningKeysRestored(true);
      })
      .catch((error: unknown) => {
        console.warn('[RemoteChat] Failed to restore signing keys:', error);
        restoredSigningKeysRef.current = null;
        // Still mark as restored so session validation can proceed
        // (it will fail and prompt for 2FA if keys are truly missing)
        setSigningKeysRestored(true);
      });
  }, []);

  useEffect(() => {
    const embeddedLoadingSuppressed = isMobileEmbed || detectMobileEmbed();
    const hasEmbeddedInitialContent = Boolean(
      embeddedLoadingSuppressed &&
      isAuthenticated &&
      signingKeysRestored &&
      !(requiresTwoFactor && twoFactorChallenge) &&
      !showLoginDialog &&
      !error &&
      employeeId &&
      initialSessionSnapshot
    );
    // Determine if we have content ready to show the user:
    // - 2FA form (requiresTwoFactor with active challenge)
    // - Login dialog (showLoginDialog)
    // - Error screen (error or missing agent after init)
    // - Chat UI (isAuthenticated && agent && employeeId)
    const hasContentToShow =
      (requiresTwoFactor && Boolean(twoFactorChallenge)) ||
      showLoginDialog ||
      error ||
      (isAuthenticated && employeeId && (agent || initialSessionSnapshot));

    const isReady = hasContentToShow && (!isInitializing || hasEmbeddedInitialContent);

    if (!readyEventDispatchedRef.current && isReady) {
      readyEventDispatchedRef.current = true;
      const payload = {
        type: 'REMOTE_CHAT_READY',
        employeeId,
        sessionId: sessionIdParam ?? null,
      };
      console.log('[RemoteChat] Dispatching REMOTE_CHAT_READY', {
        employeeId,
        sessionId: sessionIdParam,
        hasAgent: Boolean(agent),
        hasInitialSessionSnapshot: Boolean(initialSessionSnapshot),
        isAuthenticated,
        requiresTwoFactor,
        showLoginDialog,
        hasError: Boolean(error),
      });
      try {
        window.dispatchEvent(new CustomEvent('remoteChatReady', { detail: payload }));
      } catch (error) {
        console.warn('[RemoteChat] Failed to dispatch ready event', error);
      }
      try {
        if (window.parent && window.parent !== window) {
          window.parent.postMessage(payload, '*');
        }
      } catch (error) {
        console.warn('[RemoteChat] Failed to post ready message to parent', error);
      }
      try {
        const bridge = (window as any).ReactNativeWebView;
        if (bridge && typeof bridge.postMessage === 'function') {
          bridge.postMessage(JSON.stringify(payload));
        }
      } catch (error) {
        console.warn('[RemoteChat] Failed to notify ReactNative bridge', error);
      }
    }

    if (!isReady) {
      readyEventDispatchedRef.current = false;
    }
  }, [
    isInitializing,
    requiresTwoFactor,
    showLoginDialog,
    error,
    isAuthenticated,
    isMobileEmbed,
    signingKeysRestored,
    agent,
    employeeId,
    initialSessionSnapshot,
  ]);
  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const isMobile = detectMobileEmbed();
    setIsMobileEmbed(isMobile);
  }, []);

  useEffect(() => {
    deviceLabelRef.current = twoFactorDeviceLabel;
  }, [twoFactorDeviceLabel]);

  const sessionApiConfig = useMemo(() => {
    return {
      buildInitSessionPath: (targetEmployeeId: string | null | undefined, _provider: Provider) =>
        targetEmployeeId ? '/chats/init' : null,
      buildStopChatPath: (sessionIdParam: string) =>
        `/chats/${encodeURIComponent(sessionIdParam)}/stop`,
    };
  }, [employeeId]);

  const handleMobileBack = useCallback(() => {
    if (closeTopDialog()) return;
    trackRemoteEvent('remote_chat_back_click');
    if (typeof window === 'undefined') {
      return;
    }
    const bridge = (window as any).ReactNativeWebView;
    const navigateToNativeCloseTarget = () => {
      try {
        window.location.assign('aglit-mobile://close-chat');
      } catch (error) {
        console.warn('[RemoteChatPage] Failed to navigate to native close target:', error);
      }
    };
    if (bridge && typeof bridge.postMessage === 'function') {
      trackRemoteEvent('remote_chat_back_navigate', { target: 'native_bridge' });
      bridge.postMessage(JSON.stringify({ type: 'mobileBackTapped' }));
      return;
    }
    // Check if we're in mobile via query param - if so, don't fall back to history.back()
    // as that would navigate to a web page instead of closing the modal
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('client') === 'mobile') {
        trackRemoteEvent('remote_chat_back_navigate', { target: 'native_close_url' });
        navigateToNativeCloseTarget();
        return;
      }
    } catch {
      // Ignore URL parsing errors
    }
    trackRemoteEvent('remote_chat_back_navigate', { target: 'history_back' });
    window.history.back();
  }, [trackRemoteEvent]);

  const handleChatDeleted = useCallback(() => {
    trackRemoteEvent('remote_chat_deleted');
    if (typeof window === 'undefined') return;
    const bridge = (window as any).ReactNativeWebView;
    if (bridge?.postMessage) {
      bridge.postMessage(JSON.stringify({ type: 'chatDeleted' }));
      return;
    }
    if (window.parent !== window) {
      window.parent.postMessage({ type: 'chatDeleted' }, '*');
    }
    // Route home by path: the public app origin can differ from this page's origin.
    if (!navigateWithinApp('/')) window.location.assign(getPublicAppOrigin());
  }, [trackRemoteEvent]);

  // Persist default voice mode when user toggles mode in remote chat
  // Debounce to avoid spamming config updates
  const modeUpdateTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleModeChange = useCallback(
    (newMode: ChatUIMode) => {
      trackRemoteEvent('remote_chat_mode_toggle_click', { next_mode: newMode });
      // Update local state immediately
      setChatModeParam(newMode);

      if (isMobileNativeRuntimeView() || (typeof window !== 'undefined' && isScopedRemoteChatRoute())) {
        // Session mode uses the native session API; the mobile runtime has no
        // separate model-facing agent-default chat configuration tool.
        return;
      }

      // Skip persistence if no agent ID
      if (!employeeId) {
        return;
      }

      // Debounce the config update (1 second)
      if (modeUpdateTimeoutRef.current) {
        clearTimeout(modeUpdateTimeoutRef.current);
      }
      const targetEmployeeId = employeeId; // Capture for closure
      modeUpdateTimeoutRef.current = setTimeout(() => {
        trackRemoteEvent('remote_chat_mode_persist_attempt', {
          next_mode: newMode,
        });
        // Fire-and-forget tool call to persist the default voice mode
        void executeTool({
          toolName: 'p1_chat',
          args: {
            action: 'update_config',
            employee_id: targetEmployeeId,
            default_voice_mode: newMode === 'voice',
          },
          x_aglit_ai_tool_reason: `Update default voice mode for ${targetEmployeeId} from Console`,
          employeeId: targetEmployeeId,
        })
          .then(() => {
            trackRemoteEvent('remote_chat_mode_persist_succeeded', {
              next_mode: newMode,
            });
          })
          .catch((error: unknown) => {
            console.warn('[RemoteChatPage] Failed to persist default voice mode:', error);
            trackRemoteEvent('remote_chat_mode_persist_failed', {
              next_mode: newMode,
              error_message: error instanceof Error ? error.message : String(error),
            });
          });
      }, 1000);
    },
    [employeeId, trackRemoteEvent]
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (!hasParsedInitialUrlParamsRef.current) {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const desired = chatModeParam === 'voice' ? 'voice' : 'chat';
    if (params.get('mode') === desired) {
      return;
    }
    params.set('mode', desired);
    const newQuery = params.toString();
    const nextUrl = `${window.location.pathname}${newQuery ? `?${newQuery}` : ''}${
      window.location.hash ?? ''
    }`;
    window.history.replaceState(window.history.state, '', nextUrl);
    setUrlRewriteRevision(current => current + 1);
  }, [chatModeParam]);

  const resolvedChatMode = useMemo<'user' | 'public'>(
    () => resolveChatMode(),
    [urlRewriteRevision, isAuthenticated]
  );

  const remoteRuntimeApiBasePath = useMemo(() => {
    const defaultApiBase = REMOTE_API_PREFIX;
    if (typeof window === 'undefined') {
      return defaultApiBase;
    }
    const runtime = getRemoteRuntime();
    if (isScopedRemoteChatRoute() || runtime.enabled) {
      return resolveRemoteRuntimeApiBaseUrl(
        runtime.apiBasePath?.replace(/\/$/, '') || defaultApiBase
      );
    }
    const hostname = (window.location.hostname || '').trim().toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.endsWith('.localhost') ||
      hostname === 'aglit.test' ||
      hostname.endsWith('.aglit.test') ||
      hostname === 'aglit.app' ||
      hostname.endsWith('.aglit.app')
    ) {
      return getDesktopLocalApiBaseUrl();
    }
    return getRemoteRuntime().apiBasePath?.replace(/\/$/, '') || defaultApiBase;
  }, [resolvedChatMode]);

  const isPublicChat = resolvedChatMode === 'public';
  const isScopedRemoteWorkspaceChat = isScopedRemoteChatRoute();
  const canShowEmailLoginDialog = isPublicChat || isScopedRemoteWorkspaceChat;
  const cacheScope = useMemo<'user' | 'public'>(
    () => (isPublicChat ? 'public' : 'user'),
    [isPublicChat]
  );

  const rewriteCurrentRemoteUrl = useCallback((params: URLSearchParams) => {
    if (typeof window === 'undefined') {
      return;
    }
    const nextQuery = params.toString();
    const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash || ''}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash || ''}`;
    if (nextUrl === currentUrl) {
      return;
    }
    window.history.replaceState(window.history.state, '', nextUrl);
    setUrlRewriteRevision(current => current + 1);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !isRemoteAccessPagePath(window.location.pathname)) {
      return;
    }
    const url = new URL(window.location.href);
    const chatRoute = matchRemoteRoute(url.pathname, url.search).routeId === 'employeeChat';
    let mutated = false;
    for (const key of [
      'sessionId', 'session', 'sessionOwnerToken', 'remoteSession',
      'accessToken', 'apiKey', 'api_key', 'email',
    ]) {
      if (key === 'sessionId' && chatRoute) continue;
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        mutated = true;
      }
    }
    if (!mutated) {
      return;
    }
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    window.dispatchEvent(
      new CustomEvent('aglit:remote-url-changed', {
        detail: {
          href: window.location.href,
          replace: true,
        },
      })
    );
  }, []);

  const clearPublicApiKeyState = useCallback(() => {
    clearPublicRuntimeApiKey();
    if (typeof window === 'undefined') {
      return;
    }
    const params = new URLSearchParams(window.location.search);
    let mutated = false;
    if (params.has('apiKey')) {
      params.delete('apiKey');
      mutated = true;
    }
    if (params.has('api_key')) {
      params.delete('api_key');
      mutated = true;
    }
    if (mutated) {
      rewriteCurrentRemoteUrl(params);
    }
  }, [rewriteCurrentRemoteUrl]);

  const syncRecoveredWorkspaceDeviceId = useCallback(
    (payload: unknown) => {
      if (typeof window === 'undefined') {
        return;
      }
      if (!isScopedRemoteChatRoute()) {
        return;
      }

      const recoveredDeviceId = getWorkspaceDeviceIdFromAuthPayload(payload);
      if (!recoveredDeviceId) {
        return;
      }

      const params = new URLSearchParams(window.location.search);
      const currentDeviceId = params.get('deviceId')?.trim() || null;
      if (!currentDeviceId) {
        params.set('deviceId', recoveredDeviceId);
        rewriteCurrentRemoteUrl(params);
      }
    },
    [rewriteCurrentRemoteUrl]
  );

  const remoteChatAuthPath = useMemo(() => {
    if (typeof window === 'undefined') {
      return `${remoteRuntimeApiBasePath}/auth`;
    }
    const params = new URLSearchParams(window.location.search);
    const authQuery = new URLSearchParams(
      buildRemoteDeviceAuthQuery({
        deviceId: remoteRouteDeviceId || getRemoteDeviceId(),
        loginToken: params.get('loginToken')?.trim() || null,
      })
    );
    const queryString = authQuery.toString();
    return `${remoteRuntimeApiBasePath}/auth${queryString ? `?${queryString}` : ''}`;
  }, [
    remoteRuntimeApiBasePath,
    remoteRouteDeviceId,
    sessionIdParam,
    urlRewriteRevision,
  ]);

  const shouldPreserveVerifiedWorkspaceSession = useCallback((): boolean => {
    return isScopedRemoteChatReady();
  }, []);

  const shouldPreserveRecentWorkspaceValidation = useCallback(
    (validationSessionId?: string | null): boolean => {
      if (!shouldPreserveVerifiedWorkspaceSession()) {
        return false;
      }

      const lastSuccessfulValidation = lastSuccessfulWorkspaceValidationRef.current;
      if (!lastSuccessfulValidation) {
        return false;
      }

      if (Date.now() - lastSuccessfulValidation.at > 15000) {
        return false;
      }

      const normalizedValidationSessionId =
        typeof validationSessionId === 'string' && validationSessionId.trim().length > 0
          ? validationSessionId.trim()
          : null;
      if (!normalizedValidationSessionId) {
        return true;
      }

      return lastSuccessfulValidation.sessionId === normalizedValidationSessionId;
    },
    [shouldPreserveVerifiedWorkspaceSession]
  );

  const [requestingNewCode, setRequestingNewCode] = useState(false);
  const twoFactorCodeInputId = useId();
  const isAuditMode = useMemo(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    const auditMode = new URLSearchParams(window.location.search).get('audit')?.trim();
    return auditMode === '1' || auditMode === 'full';
  }, [urlRewriteRevision]);
  const includeFullToolDataForAudit = isAuditMode;

  // Keep requiresTwoFactorRef in sync with state so the callback can read
  // the latest value without needing requiresTwoFactor in the dependency array
  useEffect(() => {
    isAuthenticatedRef.current = isAuthenticated;
  }, [isAuthenticated]);

  useEffect(() => {
    requiresTwoFactorRef.current = requiresTwoFactor;
  }, [requiresTwoFactor]);

  const applyUrlParams = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const isScopedRemoteRoute = isScopedRemoteChatRoute();
    if (isScopedRemoteRoute) {
      let didRewriteWorkspaceQuery = false;
      // Employee links use this query to select an attached phone or simulator.
      // Only a concrete device route already carries the same target in its path.
      if (matchRemoteRoute(window.location.pathname).deviceId && params.has('deviceId')) {
        params.delete('deviceId');
        didRewriteWorkspaceQuery = true;
      }
      console.log('[RemoteChatPage] applyUrlParams:scoped-route', {
        pathname: window.location.pathname,
        didRewriteWorkspaceQuery,
      });
      if (didRewriteWorkspaceQuery) {
        rewriteCurrentRemoteUrl(params);
      }
    }
    if (resolveChatMode() === 'public' && !isRemoteAccessPagePath(window.location.pathname)) {
      // Agent API keys are retired: scrub any key left in the URL or by older builds.
      clearPublicApiKeyState();
    }
    const pathParams = extractChatRouteParams(window.location.pathname);
    const shouldUseRemoteRouteSessionId =
      remoteRouteView === 'chat' || isRemoteAccessPagePath(window.location.pathname);
    const routeSessionId = shouldUseRemoteRouteSessionId ? remoteRouteSessionId : null;
    const forkParam = params.get('forkSession');
    const normalizedForkParam = forkParam && forkParam.trim().length > 0 ? forkParam.trim() : null;
    if (normalizedForkParam) {
      hasExplicitForkParamRef.current = true;
    }
    setForkSessionId(normalizedForkParam);
    const sessionParam = shouldUseRemoteRouteSessionId ? null : params.get('sessionId');
    const normalizedSessionParam =
      sessionParam && sessionParam.trim().length > 0
        ? sessionParam.trim()
        : resolveRemoteChatSessionId({
            pathname: window.location.pathname,
            storedSessionId: routeSessionId,
            querySessionId: pathParams.sessionId,
          });
    if (normalizedSessionParam) {
      explicitSessionIdsRef.current.add(normalizedSessionParam);
    }
    setSessionIdParam(normalizedSessionParam);
    console.log('[RemoteChatPage] applyUrlParams:resolved', {
      pathname: window.location.pathname,
      pathEmployeeId: pathParams.employeeId,
      routeSessionId,
      normalizedSessionParam,
      remoteRouteEmployeeId,
      remoteRouteSessionInitEmployeeId,
      remoteResolvedContextEmployeeId: remoteResolvedContext?.resolvedEmployeeId ?? null,
    });
    const contextParam = params.get('context');
    const normalizedContext =
      decodeScenarioContextParam(
        contextParam && contextParam.trim().length > 0 ? contextParam.trim() : null
      ) ?? initialSessionContext;
    setSessionContextParam(normalizedContext);
    const scenarioParam =
      params.get('scenarioId') || params.get('scenario') || params.get('sceenario');
    const normalizedScenario =
      scenarioParam && scenarioParam.trim().length > 0 ? scenarioParam.trim() : null;
    pendingScenarioIdRef.current = normalizedScenario;
    const modeParam = params.get('mode');
    const normalizedMode = normalizeChatModeParam(modeParam);
    if (normalizedMode) {
      hasExplicitModeParamRef.current = true;
      setChatModeParam(normalizedMode);
    }
    hasParsedInitialUrlParamsRef.current = true;
  }, [clearPublicApiKeyState, remoteRouteSessionId, remoteRouteView, rewriteCurrentRemoteUrl]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const notifyLocationChanged = () => {
      setUrlRewriteRevision(current => current + 1);
    };

    window.addEventListener('popstate', notifyLocationChanged);
    window.addEventListener('aglit:remote-route-change', notifyLocationChanged as EventListener);
    return () => {
      window.removeEventListener('popstate', notifyLocationChanged);
      window.removeEventListener(
        'aglit:remote-route-change',
        notifyLocationChanged as EventListener
      );
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || cacheHydratedRef.current) {
      return;
    }

    const matchedRemoteRoute = matchRemoteRoute(window.location.pathname);
    if (matchedRemoteRoute.matched || isRemoteAccessPagePath(window.location.pathname)) {
      const pathParams = extractChatRouteParams(window.location.pathname);
      const requestedEmployeeId = remoteRouteEmployeeId || pathParams.employeeId;
      const requestedSessionId = remoteRouteSessionId || pathParams.sessionId;
      const keys = Array.from(
        new Set([
          buildRemoteChatCacheKey(cacheScope, requestedEmployeeId, requestedSessionId),
          buildRemoteChatCacheKey(cacheScope, requestedEmployeeId, null),
          buildRemoteChatCacheKey(cacheScope, null, requestedSessionId),
          buildRemoteChatCacheKey(cacheScope, null, null),
        ])
      );
      keys.forEach(key => window.localStorage.removeItem(key));
      cacheHydratedRef.current = true;
      console.log('[RemoteChatPage] Scoped remote route cache handling', {
        pathname: window.location.pathname,
        requestedEmployeeId,
        requestedSessionId,
        routeId: matchedRemoteRoute.routeId,
        preservedCache: false,
      });
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const pathParams = extractChatRouteParams(window.location.pathname);
    const requestedSurface = initialSurface ?? resolveRemoteChatSurface(window.location.search);
    const querySessionId = params.get('sessionId')?.trim() || null;
    const requestedEmployeeId = pathParams.employeeId;
    const requestedSessionId = querySessionId || pathParams.sessionId;
    const shouldForceFreshSession =
      (requestedSurface === 'new-chat' ||
        requestedSurface === 'desktop' ||
        requestedSurface === 'terminal') &&
      !requestedSessionId;
    const keys = Array.from(
      new Set([
        buildRemoteChatCacheKey(cacheScope, requestedEmployeeId, requestedSessionId),
        buildRemoteChatCacheKey(cacheScope, requestedEmployeeId, null),
        buildRemoteChatCacheKey(cacheScope, null, requestedSessionId),
        buildRemoteChatCacheKey(cacheScope, null, null),
      ])
    );

    if (shouldForceFreshSession) {
      cacheHydratedRef.current = true;
      console.log('[RemoteChatPage] Skipping cached chat restore for fresh remote surface', {
        requestedSurface,
      });
      return;
    }

    let restored = false;
    for (const key of keys) {
      try {
        const raw = window.localStorage.getItem(key);
        if (!raw) {
          continue;
        }
        const parsed = JSON.parse(raw) as RemoteChatCachedState;
        if (
          !parsed ||
          parsed.version !== REMOTE_CHAT_CACHE_VERSION ||
          parsed.scope !== cacheScope
        ) {
          continue;
        }

        const cachedEmployeeId =
          typeof parsed.employeeId === 'string' && parsed.employeeId.trim().length > 0
            ? parsed.employeeId.trim()
            : null;
        const cachedSessionId =
          typeof parsed.sessionId === 'string' && parsed.sessionId.trim().length > 0
            ? parsed.sessionId.trim()
            : null;
        if (requestedEmployeeId && cachedEmployeeId && cachedEmployeeId !== requestedEmployeeId) {
          continue;
        }
        if (requestedSessionId && cachedSessionId && cachedSessionId !== requestedSessionId) {
          continue;
        }

        if (!requestedEmployeeId && cachedEmployeeId) {
          const normalizedCachedEmployeeId = resolveRemoteConversationEmployeeId(
            window.location.pathname,
            cachedEmployeeId,
            null
          );
          if (normalizedCachedEmployeeId) {
            setEmployeeId(prev => (prev && prev.trim().length > 0 ? prev : normalizedCachedEmployeeId));
          }
        }
        if (parsed.agent) {
          const normalized = normalizeAgentForRemoteChat(parsed.agent);
          if (normalized) {
            setAgent(prev => prev ?? normalized);
          }
        }
        if (parsed.config) {
          setPersistedSnapshotConfig(prev => prev ?? parsed.config);
        }
        if (
          parsed.initialSessionSnapshot &&
          !isPlaceholderConversationSnapshot(parsed.initialSessionSnapshot)
        ) {
          setInitialSessionSnapshot(prev =>
            isPlaceholderConversationSnapshot(prev)
              ? parsed.initialSessionSnapshot
              : (prev ?? parsed.initialSessionSnapshot)
          );
        }
        if (!requestedSessionId && cachedSessionId) {
          explicitSessionIdsRef.current.add(cachedSessionId);
          setSessionIdParam(prev => (prev && prev.trim().length > 0 ? prev : cachedSessionId));
        }
        if (
          !isRemoteAccessPagePath(window.location.pathname) &&
          !hasExplicitModeParamRef.current &&
          parsed.chatMode === 'voice'
        ) {
          setChatModeParam('voice');
        }
        restored = true;
        break;
      } catch (cacheError) {
        console.warn('[RemoteChatPage] Failed to restore cached chat state:', cacheError);
      }
    }

    cacheHydratedRef.current = true;
    if (restored) {
      console.log('[RemoteChatPage] Restored cached chat state');
    }
  }, [cacheScope, initialSessionContext, initialSurface, remoteRouteEmployeeId, remoteRouteSessionId]);

  useEffect(() => {
    applyUrlParams();
  }, [
    applyUrlParams,
    remoteRouteEmployeeId,
    remoteRouteSessionId,
    urlRewriteRevision,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    if (
      matchRemoteRoute(window.location.pathname).matched ||
      isRemoteAccessPagePath(window.location.pathname)
    ) {
      return;
    }
    const cacheableInitialSessionSnapshot = isPlaceholderConversationSnapshot(
      initialSessionSnapshot
    )
      ? null
      : initialSessionSnapshot;

    if (!agent && !persistedSnapshotConfig && !cacheableInitialSessionSnapshot) {
      return;
    }

    const payload: RemoteChatCachedState = {
      version: REMOTE_CHAT_CACHE_VERSION,
      scope: cacheScope,
      savedAt: Date.now(),
      employeeId,
      sessionId: sessionIdParam,
      chatMode: chatModeParam,
      agent,
      config: sanitizeConfigForCache(persistedSnapshotConfig),
      initialSessionSnapshot: sanitizeConversationForCache(cacheableInitialSessionSnapshot),
    };

    const keys = Array.from(
      new Set([
        buildRemoteChatCacheKey(cacheScope, employeeId, sessionIdParam),
        buildRemoteChatCacheKey(cacheScope, employeeId, null),
        buildRemoteChatCacheKey(cacheScope, null, sessionIdParam),
        buildRemoteChatCacheKey(cacheScope, null, null),
      ])
    );

    try {
      const serialized = JSON.stringify(payload);
      keys.forEach(key => window.localStorage.setItem(key, serialized));
    } catch (cacheError) {
      if (isStorageQuotaError(cacheError)) {
        try {
          clearRemoteChatCache(window.localStorage);
          const fallbackPayload: RemoteChatCachedState = {
            ...payload,
            initialSessionSnapshot: payload.initialSessionSnapshot
              ? {
                  ...payload.initialSessionSnapshot,
                  toolExecutions: [],
                  bugs: undefined,
                }
              : null,
          };
          const fallbackSerialized = JSON.stringify(fallbackPayload);
          keys.forEach(key => window.localStorage.setItem(key, fallbackSerialized));
          return;
        } catch (fallbackError) {
          console.warn(
            '[RemoteChatPage] Failed to persist cached chat state after clearing cache:',
            fallbackError
          );
          return;
        }
      }
      console.warn('[RemoteChatPage] Failed to persist cached chat state:', cacheError);
    }
  }, [
    cacheScope,
    employeeId,
    sessionIdParam,
    chatModeParam,
    agent,
    persistedSnapshotConfig,
    initialSessionSnapshot,
  ]);

  const runSessionValidation = useCallback(
    async (options?: {
      silent?: boolean;
      forceChallengeReset?: boolean;
      bypassInFlightGuard?: boolean;
    }) => {
      logRemoteChatDebug('runSessionValidation:start', {
        options,
        pathname: typeof window !== 'undefined' ? window.location.pathname : null,
        sessionIdParam,
        isAuthenticated,
        hasCompletedInitialAuthValidation,
        isInitializing,
        bypassValidation: shouldBypassWorkspaceSessionValidation(),
      });
      if (hasAuthorizedRouteHistory || shouldBypassWorkspaceSessionValidation()) {
        logRemoteChatDebug('runSessionValidation:bypass', {
          pathname: typeof window !== 'undefined' ? window.location.pathname : null,
          sessionIdParam,
        });
        if (retryTimerRef.current !== null) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
        validationRetryAttemptRef.current = 0;
        validationInFlightRef.current = false;
        encryptionRepairAttemptedRef.current = false;
        missingDeviceVerificationRecoveryRef.current = false;
        reconnectableAuthRetryRef.current = 0;
        setError(null);
        setConnectionNotice(null);
        setRequiresTwoFactor(false);
        setTwoFactorChallenge(null);
        setTwoFactorError(null);
        setShowLoginDialog(false);
        setIsAuthenticated(true);
        setHasCompletedInitialAuthValidation(true);
        setIsInitializing(false);
        return;
      }

      const bypassInFlightGuard = options?.bypassInFlightGuard === true;
      if (!bypassInFlightGuard && validationInFlightRef.current) {
        return;
      }
      if (!bypassInFlightGuard && options?.silent) {
        const elapsedMs = Date.now() - validationLastStartedAtRef.current;
        if (elapsedMs < 1200) {
          return;
        }
      }
      validationInFlightRef.current = true;
      validationLastStartedAtRef.current = Date.now();

      const isInitialValidation = !options?.silent && !hasCompletedInitialAuthValidation;
      if (!options?.silent) {
        setIsInitializing(true);
      }

      const clearRetryState = () => {
        validationRetryAttemptRef.current = 0;
        if (retryTimerRef.current !== null) {
          clearTimeout(retryTimerRef.current);
          retryTimerRef.current = null;
        }
      };

      const scheduleValidationRetry = ({
        reason,
        responseStatus,
        isTimeout,
      }: {
        reason: string;
        responseStatus?: number;
        isTimeout?: boolean;
      }): boolean => {
        if (typeof window === 'undefined') {
          return false;
        }
        if (retryTimerRef.current !== null) {
          return true;
        }

        const enrollmentUnavailable = reason === REMOTE_ENROLLMENT_UNAVAILABLE;
        const maxAttempts = enrollmentUnavailable ? 2 : isPublicChat
          ? PUBLIC_MODE_MAX_AUTO_RETRIES
          : USER_MODE_MAX_AUTO_RETRIES;
        const nextAttempt = validationRetryAttemptRef.current + 1;
        if (nextAttempt > maxAttempts) {
          return false;
        }

        validationRetryAttemptRef.current = nextAttempt;
        const delayMs = enrollmentUnavailable
          ? 5_000 * 3 ** (nextAttempt - 1)
          : Math.min(1200 * Math.pow(1.6, nextAttempt - 1), 10000);
        console.warn('[RemoteChat] Session validation retry scheduled', {
          reason,
          responseStatus,
          attempt: nextAttempt,
          maxAttempts,
          delayMs,
          isTimeout: Boolean(isTimeout),
        });
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          void runSessionValidation({ silent: true });
        }, delayMs);
        return true;
      };

      const retryEncryptionBinding = (reason: string) => {
        if (!encryptionRepairAttemptedRef.current) {
          encryptionRepairAttemptedRef.current = true;
          void runtimeAPI.repairSecurityBinding(reason).catch(() => {});
        }
        setIsAuthenticated(false);
        setShowLoginDialog(false);
        setRequiresTwoFactor(false);
        setTwoFactorChallenge(null);
        setConnectionNotice(DESKTOP_RECONNECT_NOTICE);
        if (!scheduleValidationRetry({ reason })) {
          setError('Could not establish encryption with this computer. Retry the connection.');
        }
      };

      const keepSessionAndRetry = ({
        reason,
        responseStatus,
        notice,
      }: {
        reason: string;
        responseStatus?: number;
        notice?: string;
      }): boolean => {
        if (!isAuthenticatedRef.current) {
          return false;
        }

        setError(null);
        setConnectionNotice(notice ?? DESKTOP_RECONNECT_NOTICE);

        const didScheduleRetry = scheduleValidationRetry({ reason, responseStatus });
        if (!didScheduleRetry) {
          if (reason === REMOTE_ENROLLMENT_UNAVAILABLE) return false;
          // Keep trying in the background for already-connected chats.
          validationRetryAttemptRef.current = 0;
          scheduleValidationRetry({
            reason: `${reason}-persistent`,
            responseStatus,
          });
        }
        return true;
      };

      const preserveScopedLocalWorkspaceSessionOnAuthFailure = ({
        reason,
        responseStatus,
      }: {
        reason: string;
        responseStatus?: number;
      }): boolean => {
        const isScopedSessionRoute =
          Boolean(sessionIdParam && sessionIdParam.trim().length > 0) && isScopedRemoteChatRoute();
        const isLocalVanityRemoteRoute =
          typeof window !== 'undefined' &&
          (window.location.hostname.trim().toLowerCase().endsWith('.localhost') ||
            window.location.hostname.trim().toLowerCase().endsWith('.aglit.test') ||
            window.location.hostname.trim().toLowerCase().endsWith('.aglit.app')) &&
          isScopedSessionRoute;

        const canPreserveScopedRemoteSession =
          isScopedSessionRoute &&
          !isPublicChat &&
          (isLocalVanityRemoteRoute || detectMobileEmbed() || isAuthenticatedRef.current);

        if (!canPreserveScopedRemoteSession) {
          return false;
        }

        clearRetryState();
        setError(null);
        setShowLoginDialog(false);
        setRequiresTwoFactor(false);
        setTwoFactorChallenge(null);
        setTwoFactorError(null);
        setIsAuthenticated(true);
        setConnectionNotice(DESKTOP_RECONNECT_NOTICE);

        const didScheduleRetry = scheduleValidationRetry({ reason, responseStatus });
        if (!didScheduleRetry && typeof window !== 'undefined') {
          validationRetryAttemptRef.current = 0;
          retryTimerRef.current = window.setTimeout(() => {
            retryTimerRef.current = null;
            void runSessionValidation({ silent: true });
          }, 1500);
        }

        return true;
      };

      try {
        // Reuse a pairing already restored for this device. A missing pairing
        // still asks native to restore it before starting server authentication.
        if (isMobileEmbed && !isPublicChat) {
          await requestMobileRemoteSessionMaterial(remoteRouteDeviceId || getRemoteDeviceId(), 15_000);
        }
        const headers: Record<string, string> = {
          ...(isPublicChat ? getRemotePublicApiAuthHeaders() : getRemoteUserAuthHeaders()),
          'X-Requested-With': 'XMLHttpRequest',
          'Cache-Control': 'no-cache',
        };

        if (isPublicChat) {
          const validationSessionId =
            typeof sessionIdParam === 'string' && sessionIdParam.trim().length > 0
              ? sessionIdParam.trim()
              : null;
          const ownerToken = validationSessionId
            ? getPublicChatSessionOwnerToken(validationSessionId)
            : null;
          if (ownerToken) {
            headers['x-aglit-session-owner'] = ownerToken;
          }
          const publicAuthSessionId = getResolvedPublicAuthContext(validationSessionId).sessionId;
          if (publicAuthSessionId && !publicAuthSessionId.startsWith('workspace:')) {
            headers['x-aglit-public-chat-session'] = publicAuthSessionId;
          }
        }

        const clientInstanceId = getRemoteSessionClientId();
        clientInstanceIdRef.current = clientInstanceId;
        if (clientInstanceId) {
          headers['X-Aglit-Client-Instance'] = clientInstanceId;
        }

        const effectiveLabel = deviceLabelRef.current?.trim();
        const resolvedLabel =
          effectiveLabel && effectiveLabel.length > 0 ? effectiveLabel : buildDefaultDeviceLabel();
        headers['X-Aglit-Device-Label'] = resolvedLabel;

        const existingToken = getRemoteSessionToken();
        if (!isPublicChat && existingToken) {
          headers['X-Aglit-Remote-Session'] = existingToken;
        }

        let authUrl =
          options?.forceChallengeReset === true
            ? `${remoteChatAuthPath}${remoteChatAuthPath.includes('?') ? '&' : '?'}resetChallenge=1`
            : remoteChatAuthPath;
        const identityDeviceId = remoteRouteDeviceId || getRemoteDeviceId();
        const needsDevicePairing = Boolean(
          identityDeviceId && ((window as any).__AGLIT_NATIVE_REVERIFICATION_DEVICE__ === identityDeviceId || requiresRemoteDevicePairing(identityDeviceId, getRemoteUserEmail()))
        );
        if (needsDevicePairing) {
          authUrl += `${authUrl.includes('?') ? '&' : '?'}pairDevice=1`;
        }
        const useEstablishedSessionRead =
          !isPublicChat && Boolean(existingToken) &&
          options?.forceChallengeReset !== true && !needsDevicePairing;
        const establishedAuthPath = `${remoteRuntimeApiBasePath}/auth/session${
          identityDeviceId ? `?deviceId=${encodeURIComponent(identityDeviceId)}` : ''
        }`;

        if (!isPublicChat && existingToken && !useEstablishedSessionRead) {
          try {
            const signingHeaders = await runtimeAPI.getSecuritySigningHeaders({}, {
              method: 'GET', path: authUrl, sessionToken: existingToken,
            });
            if (signingHeaders) {
              Object.assign(headers, signingHeaders);
            }
          } catch (signingError) {
            console.warn('[RemoteChat] Failed to sign session validation request:', signingError);
          }
        }

        // Add timeout to prevent hanging on network issues
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);

        let response: Response;
        try {
          response = useEstablishedSessionRead
            ? await runtimeAPI.fetchRaw(
                'GET', establishedAuthPath, undefined,
                { signal: controller.signal, cache: 'no-store' }
              )
            : await deviceFetch(authUrl, {
                method: 'GET',
                credentials: 'include',
                headers,
                signal: controller.signal,
              });
        } finally {
          clearTimeout(timeoutId);
        }
        if (desktopUpdateDelay(response) !== null) {
          void response.body?.cancel().catch(() => undefined);
          clearRetryState();
          setError(null);
          return;
        }

        let payload: any = null;
        let responseBodyText: string | null = null;
        if (useEstablishedSessionRead && response.ok) {
          payload = runtimeAPI.readVerifiedEstablishedAuthPayload(response);
          responseBodyText = JSON.stringify(payload);
        } else {
          try {
            responseBodyText = await response.text();
            const trimmedBody = responseBodyText.trim();
            if (trimmedBody.length > 0) {
              payload = JSON.parse(trimmedBody);
            }
          } catch {
            payload = null;
          }
        }
        const trimmedBody = typeof responseBodyText === 'string' ? responseBodyText.trim() : '';
        const receivedHtmlDocument = isHtmlDocumentPayload(trimmedBody);
        syncRecoveredWorkspaceDeviceId(payload);

        if (isPublicChat && payload?.sessionId && typeof payload.sessionId === 'string' && !shouldEnrollMissingRemoteIdentityProof(payload)) {
          await runtimeAPI.applySecurityBootstrapPayload(payload, {
            logPrefix: '[RemoteChat]',
          });
        }

        const proxyErrorCode =
          payload && typeof payload === 'object' && typeof payload.error === 'string'
            ? String(payload.error)
            : null;
        const proxyErrorMessage = sanitizeRemoteErrorMessage(
          payload && typeof payload === 'object' && typeof payload.message === 'string'
            ? String(payload.message)
            : null
        );
        const proxyErrorHint = sanitizeRemoteErrorMessage(
          payload && typeof payload === 'object' && typeof payload.hint === 'string'
            ? String(payload.hint)
            : null
        );
        const looksLikeProxyError = Boolean(proxyErrorCode) && payload?.authenticated !== true;
        const normalizedProxyCode = proxyErrorCode?.toLowerCase() ?? '';
        const isTransientProxyError =
          normalizedProxyCode.includes('timeout') ||
          normalizedProxyCode.includes('temporar') ||
          normalizedProxyCode.includes('upstream') ||
          normalizedProxyCode.includes('gateway') ||
          normalizedProxyCode.includes('network');
        const isOriginUnregistered =
          response.status === 530 ||
          isOriginUnregisteredMessage(
            proxyErrorCode,
            proxyErrorMessage,
            proxyErrorHint,
            trimmedBody
          );

        if (isOriginUnregistered) {
          const didScheduleRetry = scheduleValidationRetry({
            reason: 'origin-unregistered',
            responseStatus: response.status,
          });

          if (isAuthenticatedRef.current) {
            setError(null);
            setConnectionNotice(DESKTOP_RESTART_NOTICE);

            if (!didScheduleRetry) {
              // Keep retrying while preserving the current chat when desktop restarts.
              validationRetryAttemptRef.current = 0;
              scheduleValidationRetry({
                reason: 'origin-unregistered-persistent',
                responseStatus: response.status,
              });
            }
            return;
          }

          if (didScheduleRetry) {
            if (requiresTwoFactorRef.current) {
              setTwoFactorError('Desktop app is restarting. Retrying...');
            } else if (!isPublicChat) {
              setError(DESKTOP_RESTART_ERROR);
            }
            return;
          }

          clearRetryState();
          setConnectionNotice(null);
          setError(DESKTOP_RESTART_ERROR);
          setRequiresTwoFactor(false);
          setIsAuthenticated(false);
          setShowLoginDialog(false);
          return;
        }

        if (
          receivedHtmlDocument ||
          SESSION_VALIDATION_TRANSIENT_STATUSES.has(response.status) ||
          (looksLikeProxyError && isTransientProxyError)
        ) {
          const didScheduleRetry = scheduleValidationRetry({
            reason: receivedHtmlDocument
              ? 'html-response'
              : looksLikeProxyError
                ? `proxy-${normalizedProxyCode || 'error'}`
                : 'transient-status',
            responseStatus: response.status,
          });
          if (didScheduleRetry) {
            if (requiresTwoFactorRef.current) {
              setTwoFactorError('Connection interrupted. Retrying...');
            } else if (!isAuthenticatedRef.current && !isPublicChat) {
              setError('Connection interrupted. Retrying...');
            } else {
              setError(null);
            }
            return;
          }
        }

        if (looksLikeProxyError) {
          if (
            normalizedProxyCode === 'auth_required' ||
            response.status === 401 ||
            response.status === 403
          ) {
            if (
              preserveScopedLocalWorkspaceSessionOnAuthFailure({
                reason: `workspace-auth-${normalizedProxyCode || response.status}`,
                responseStatus: response.status,
              })
            ) {
              return;
            }
            clearRetryState();
            setError(
              'Sign in required. Open console.aglit.ai, sign in again, then reload this page.'
            );
          } else if (normalizedProxyCode.includes('tunnel')) {
            clearRetryState();
            const errorInfo = REMOTE_ACCESS_ERRORS.TUNNEL_UNREACHABLE;
            setError(
              `${errorInfo.title} ${errorInfo.message}${proxyErrorHint ? ` ${proxyErrorHint}` : ''}`.trim()
            );
          } else {
            clearRetryState();
            const message = proxyErrorMessage || 'Unable to verify remote chat session.';
            setError(`${message}${proxyErrorHint ? ` ${proxyErrorHint}` : ''}`.trim());
          }
          setRequiresTwoFactor(false);
          setIsAuthenticated(false);
          setShowLoginDialog(false);
          return;
        }

        // Check for desktop unavailable / tunnel not registered errors
        // These should show a clear error instead of the 2FA verification screen
        const isDesktopUnavailable =
          response.status === 404 ||
          response.status >= 500 ||
          (payload?.error === 'Not Found' &&
            typeof payload?.message === 'string' &&
            payload.message.toLowerCase().includes('tunnel'));

        if (isDesktopUnavailable) {
          if (
            keepSessionAndRetry({
              reason: 'desktop-unavailable',
              responseStatus: response.status,
            })
          ) {
            return;
          }
          clearRetryState();
          const errorInfo =
            response.status >= 500
              ? REMOTE_ACCESS_ERRORS.DESKTOP_UNREACHABLE
              : REMOTE_ACCESS_ERRORS.TUNNEL_UNREACHABLE;
          setError(`${errorInfo.title} ${errorInfo.message}`);
          setRequiresTwoFactor(false);
          setIsAuthenticated(false);
          setShowLoginDialog(false);
          return;
        }

        // If the response wasn't JSON, prefer showing a connectivity/auth message over the
        // public-chat API key prompt (which is not applicable in user-remote mode).
        if (!response.ok && payload === null) {
          if (
            (response.status === 401 || response.status === 403) &&
            preserveScopedLocalWorkspaceSessionOnAuthFailure({
              reason: `workspace-auth-non-json-${response.status}`,
              responseStatus: response.status,
            })
          ) {
            return;
          }
          if (
            keepSessionAndRetry({
              reason: 'non-json-error-response',
              responseStatus: response.status,
            })
          ) {
            return;
          }
          clearRetryState();
          if (response.status === 401 || response.status === 403) {
            setError(
              'Sign in required. Open console.aglit.ai, sign in again, then reload this page.'
            );
          } else {
            const errorInfo =
              response.status >= 500
                ? REMOTE_ACCESS_ERRORS.DESKTOP_UNREACHABLE
                : REMOTE_ACCESS_ERRORS.TUNNEL_UNREACHABLE;
            setError(`${errorInfo.title} ${errorInfo.message}`);
          }
          setRequiresTwoFactor(false);
          setIsAuthenticated(false);
          setShowLoginDialog(false);
          return;
        }

        if (response.ok && payload === null) {
          if (
            keepSessionAndRetry({
              reason: 'non-json-success-response',
              responseStatus: response.status,
            })
          ) {
            return;
          }
          clearRetryState();
          const errorInfo = REMOTE_ACCESS_ERRORS.DESKTOP_UNREACHABLE;
          setError(`${errorInfo.title} ${errorInfo.message}`);
          setRequiresTwoFactor(false);
          setIsAuthenticated(false);
          setShowLoginDialog(false);
          return;
        }

        const showEnrollmentUnavailable = () => {
          if (keepSessionAndRetry({
            reason: REMOTE_ENROLLMENT_UNAVAILABLE,
            notice: REMOTE_ENROLLMENT_RETRY_MESSAGE,
          })) return;
          setError(null);
          setIsAuthenticated(false);
          setRequiresTwoFactor(false);
          setTwoFactorChallenge(null);
          setShowLoginDialog(false);
          setConnectionNotice(REMOTE_ENROLLMENT_RETRY_MESSAGE);
          if (!scheduleValidationRetry({ reason: REMOTE_ENROLLMENT_UNAVAILABLE })) {
            setError(REMOTE_ENROLLMENT_RETRY_MESSAGE);
          }
        };

        if (response.ok && payload?.requiresTwoFactor === true && !isPublicChat && !isMobileEmbed &&
            identityDeviceId && !options?.forceChallengeReset) {
          const restored = await authenticateRemoteSurfaceSession({
            deviceId: identityDeviceId, isCurrent: () => getRemoteDeviceId() === identityDeviceId, teamApprovalOnly: true,
          });
          if (restored?.response?.payload?.reason === REMOTE_ENROLLMENT_UNAVAILABLE) {
            showEnrollmentUnavailable();
            return;
          }
          payload = restored?.session?.payload ?? payload;
        }

        if (response.ok && ((payload?.requiresKeyEnrollment === true && !payload?.authenticated) ||
          shouldEnrollMissingRemoteIdentityProof(payload))) {
          // Account access does not imply an encrypted runtime session. Enroll the client
          // keys and verify the returned device identity before accepting authentication.
          if (isMobileEmbed) {
            await runtimeAPI.requestMobileRemoteSessionMaterial({ timeoutMs: 15000 });
            const enrolledToken = getRemoteSessionToken();
            if (enrolledToken) {
              headers['X-Aglit-Remote-Session'] = enrolledToken;
            }
            delete headers['x-aglit-request-nonce'];
            delete headers['x-aglit-request-signature'];
            response = await runtimeAPI.fetchRaw(
              'GET', establishedAuthPath, undefined,
              { signal: AbortSignal.timeout(15000), cache: 'no-store' }
            );
            payload = response.ok
              ? runtimeAPI.readVerifiedEstablishedAuthPayload(response)
              : await response.json();
          } else {
            const pendingPairingPayload = payload;
            const pendingPairingResponse = response;
            const enrollmentClientId = clientInstanceIdRef.current ?? getRemoteSessionClientId();
            const enrollmentHeaders: Record<string, string> = {
              ...headers,
              'Content-Type': 'application/json',
              ...(isPublicChat ? getRemotePublicApiAuthHeaders() : getRemoteUserAuthHeaders()),
              'X-Requested-With': 'XMLHttpRequest',
              'X-Aglit-Device-Label': resolvedLabel,
            };
            const enrollmentCsrf = getRemotePublicApiAuthHeaders()['X-AGLIT-CSRF'];
            if (enrollmentCsrf) {
              enrollmentHeaders['X-AGLIT-CSRF'] = enrollmentCsrf;
            }
            delete enrollmentHeaders['x-aglit-request-nonce'];
            delete enrollmentHeaders['x-aglit-request-signature'];
            // A computer first seen by this browser that skipped the code (team 2FA off)
            // proves its identity against the account's registered key.
            const enrollmentFingerprint = !isPublicChat && needsDevicePairing && identityDeviceId &&
              !pendingPairingPayload?.challenge ? await loadRegisteredDeviceFingerprint(identityDeviceId) : null;
            const enrolled = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
              clientInstanceId: enrollmentClientId,
              ...(enrollmentFingerprint ? { registeredDeviceFingerprint: enrollmentFingerprint } : {}),
              logPrefix: '[RemoteChat enrollment]',
              request: async (authBody, { requestNonce }) => {
                response = await fetch(remoteChatAuthPath, {
                  method: 'POST',
                  credentials: 'include',
                  headers: { ...enrollmentHeaders, 'X-Aglit-Client-Instance': authBody.clientInstanceId,
                    'X-Aglit-Bootstrap-Version': '2', 'X-Aglit-Bootstrap-Nonce': requestNonce },
                  signal: AbortSignal.timeout(15000),
                  body: JSON.stringify({ ...authBody, deviceLabel: resolvedLabel,
                    signingKeyAlgorithm: authBody.signingKeyAlgorithm ?? undefined }),
                });
                payload = await response.json();
                return response.ok ? payload : null;
              },
            });
            if (enrolled) payload = enrolled.payload;
            if (payload?.authenticated === true && !enrolled) {
              throw new Error('Device identity verification did not complete');
            }
            if (!enrolled && payload?.reason === REMOTE_ENROLLMENT_UNAVAILABLE) {
              showEnrollmentUnavailable();
              return;
            }
            if (!enrolled && pendingPairingPayload?.challenge) {
              payload = pendingPairingPayload;
              response = pendingPairingResponse;
            }
          }
        }

        if (response.ok && payload?.requiresKeyEnrollment === true && !payload?.authenticated) {
          setIsAuthenticated(false);
          setRequiresTwoFactor(false);
          setShowLoginDialog(false);
          setConnectionNotice('Establishing a secure device session...');
          if (!scheduleValidationRetry({ reason: 'key-enrollment-pending' })) {
            setError('Unable to establish a secure device session. Reload to try again.');
          }
          return;
        }

        if (payload?.authenticated) {
          if (isPublicChat) {
            lastSuccessfulWorkspaceValidationRef.current = {
              sessionId:
                typeof sessionIdParam === 'string' && sessionIdParam.trim().length > 0
                  ? sessionIdParam.trim()
                  : null,
              at: Date.now(),
            };
          }
          reconnectableAuthRetryRef.current = 0;
          const bootstrapResult = await runtimeAPI.applySecurityBootstrapPayload(payload, {
            logPrefix: '[RemoteChat]',
          });
          const sessionTokenFromPayload = bootstrapResult.sessionToken ?? getRemoteSessionToken();
          const sessionIdFromPayload = bootstrapResult.sessionId ?? getRemoteSessionId();

          if (!isPublicChat && (!sessionTokenFromPayload || !sessionIdFromPayload)) {
            clearRetryState();
            clearRemoteSessionToken();
            setRemoteSessionId(null);

            if (!missingDeviceVerificationRecoveryRef.current) {
              missingDeviceVerificationRecoveryRef.current = true;
              await runSessionValidation({
                silent: true,
                forceChallengeReset: true,
                bypassInFlightGuard: true,
              });
              return;
            }

            setError(null);
            setConnectionNotice(null);
            setRequiresTwoFactor(true);
            setIsAuthenticated(false);
            setShowLoginDialog(false);
            setTwoFactorCode('');
            setTwoFactorChallenge(null);
            setTwoFactorError(t('webApp.sidebar.finishVerification'));
            logRemoteAuthDiagnostic('verification_prompt', {
              reason: 'missing_session_after_bootstrap', status: response.status,
              hadSession: Boolean(sessionTokenFromPayload && sessionIdFromPayload), hasChallenge: false,
              native: isMobileNativeRuntimeView(), wasAuthenticated: isAuthenticatedRef.current,
            });
            return;
          }

          missingDeviceVerificationRecoveryRef.current = false;

          if (isPublicChat) {
            const [hasPublicSigningKey, hasPublicEncryptionKey] = await Promise.all([
              runtimeAPI.hasSecuritySigningKey().catch(() => false),
              runtimeAPI.hasSecurityEncryptionKey().catch(() => false),
            ]);
            if (!hasPublicSigningKey || !hasPublicEncryptionKey) {
              clearRetryState();
              try {
                const restoredSigningKeys = restoredSigningKeysRef.current;
                const usingRestoredSigningKeys =
                  isMobileEmbed &&
                  !!restoredSigningKeys?.publicKeyBase64 &&
                  !!restoredSigningKeys?.algorithm;

                if (usingRestoredSigningKeys) {
                  console.log(
                    '[RemoteChat] Reusing restored signing keys for public session repair'
                  );
                }

                const repairHeaders: Record<string, string> = {
                  'Content-Type': 'application/json',
                  ...(isPublicChat ? getRemotePublicApiAuthHeaders() : getRemoteUserAuthHeaders()),
                  'X-Requested-With': 'XMLHttpRequest',
                };
                const repairClientInstanceId = clientInstanceIdRef.current;
                if (repairClientInstanceId) {
                  repairHeaders['X-Aglit-Client-Instance'] = repairClientInstanceId;
                }
                repairHeaders['X-Aglit-Device-Label'] = resolvedLabel;

                const existingRepairToken = getRemoteSessionToken();
                if (!isPublicChat && existingRepairToken) {
                  repairHeaders['X-Aglit-Remote-Session'] = existingRepairToken;
                }

                const repairResult = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
                  clientInstanceId: repairClientInstanceId ?? getRemoteSessionClientId(),
                  logPrefix: '[RemoteChat]',
                  signingKeyExtractable: isMobileEmbed,
                  signingKeyPreferredAlgorithm: isMobileEmbed ? 'RSA-SHA256' : undefined,
                  externalSigningPublicKey: usingRestoredSigningKeys
                    ? restoredSigningKeys?.publicKeyBase64
                    : null,
                  externalSigningKeyAlgorithm: usingRestoredSigningKeys
                    ? restoredSigningKeys?.algorithm
                    : null,
                  request: async (authBody, { requestNonce }) => {
                    const repairResponse = await fetch(remoteChatAuthPath, {
                      method: 'POST',
                      credentials: 'include',
                      headers: { ...repairHeaders,
                        'X-Aglit-Bootstrap-Version': '2', 'X-Aglit-Bootstrap-Nonce': requestNonce },
                      body: JSON.stringify({
                        clientInstanceId: repairClientInstanceId ?? undefined,
                        deviceLabel: resolvedLabel,
                        signingPublicKey: authBody.signingPublicKey,
                        signingKeyAlgorithm: authBody.signingKeyAlgorithm ?? undefined,
                        encryptionPublicKey: authBody.encryptionPublicKey,
                        encryptionKeyAlgorithm: authBody.encryptionKeyAlgorithm,
                        ...(authBody.enrollment ? { enrollment: authBody.enrollment } : {}),
                      }),
                    });
                    try {
                      const repairedPayload = await repairResponse.json();
                      return repairResponse.ok ? repairedPayload : null;
                    } catch {
                      return null;
                    }
                  },
                });

                if (repairResult?.payload?.authenticated === true) {
                  const repairedBootstrap = repairResult.bootstrap;
                  const repairedSessionId = repairedBootstrap.sessionId ?? getRemoteSessionId();

                  const [repairedSigningKeyReady, repairedEncryptionKeyReady] = await Promise.all([
                    runtimeAPI.hasSecuritySigningKey().catch(() => false),
                    runtimeAPI.hasSecurityEncryptionKey().catch(() => false),
                  ]);

                  if (repairedSessionId && repairedSigningKeyReady && repairedEncryptionKeyReady) {
                    setError(null);
                    setShowLoginDialog(false);
                    setIsAuthenticated(true);
                    setRequiresTwoFactor(false);
                    return;
                  }
                }
              } catch (repairError) {
                console.warn(
                  '[RemoteChat] Failed to repair public session crypto state:',
                  repairError
                );
              }

              clearPublicChatAuthSessionId();
              setShowLoginDialog(canShowEmailLoginDialog);
              setIsAuthenticated(false);
              setRequiresTwoFactor(false);
              return;
            }
          } else {
            const serverPublicKey = bootstrapResult.serverEncryptionPublicKey;
            if (serverPublicKey) {
              try {
                await runtimeAPI.setSecurityServerEncryptionPublicKey(serverPublicKey);
              } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);
                console.warn('[RemoteChat] Failed to persist server encryption key:', errorMessage);
                // If the error is because encryption keys are missing, we need to re-auth
                // The server thinks we're authenticated but we can't encrypt requests
                if (
                  errorMessage.includes('Encryption key not found') ||
                  errorMessage.includes('complete 2FA setup')
                ) {
                  const isEmbeddedMobileRepair =
                    isMobileEmbed ||
                    detectMobileEmbed() ||
                    Boolean((window as any).ReactNativeWebView);
                  if (isEmbeddedMobileRepair) {
                    console.log(
                      '[RemoteChat] Encryption keys missing in mobile embed, requesting native repair'
                    );
                    setError(null);
                    setConnectionNotice(DESKTOP_RECONNECT_NOTICE);
                    setRequiresTwoFactor(false);
                    setShowLoginDialog(false);
                    try {
                      window.dispatchEvent(
                        new CustomEvent('remoteSessionAuthRequired', {
                          detail: {
                            reason: 'no_encryption_key',
                          },
                        })
                      );
                    } catch (dispatchError) {
                      console.warn(
                        '[RemoteChat] Failed to dispatch mobile encryption repair event:',
                        dispatchError
                      );
                    }
                    return;
                  }
                  retryEncryptionBinding('no_encryption_key');
                  return;
                }
              }
            }
            // Before marking authenticated, verify we have encryption keys
            // This prevents the infinite loop where server says authenticated
            // but we can't actually make encrypted API calls
            let hasKeys = false;
            try {
              hasKeys = await runtimeAPI.hasSecurityEncryptionKey();
            } catch (keyError) {
              console.warn('[RemoteChat] Failed to check encryption keys:', keyError);
            }
            if (!hasKeys) {
              const isEmbeddedMobileRepair =
                isMobileEmbed || detectMobileEmbed() || Boolean((window as any).ReactNativeWebView);
              if (isEmbeddedMobileRepair) {
                console.log(
                  '[RemoteChat] Server authenticated but no encryption keys in mobile embed, requesting native repair'
                );
                setError(null);
                setConnectionNotice(DESKTOP_RECONNECT_NOTICE);
                setRequiresTwoFactor(false);
                setShowLoginDialog(false);
                try {
                  window.dispatchEvent(
                    new CustomEvent('remoteSessionAuthRequired', {
                      detail: {
                        reason: 'no_encryption_key',
                      },
                    })
                  );
                } catch (dispatchError) {
                  console.warn(
                    '[RemoteChat] Failed to dispatch mobile encryption repair event:',
                    dispatchError
                  );
                }
                return;
              }
              retryEncryptionBinding('no_encryption_key');
              return;
            }

            const serverStoredClientKey =
              typeof payload.clientEncryptionPublicKey === 'string' &&
              payload.clientEncryptionPublicKey.trim().length > 0
                ? payload.clientEncryptionPublicKey.trim()
                : null;
            if (serverStoredClientKey) {
              // Mobile embed uses native key material injected into the WebView, so skip
              // the IndexedDB-based mismatch check to avoid reauth loops.
              const injectedEncryptionKeys =
                typeof window !== 'undefined'
                  ? (window as any).__AGLIT_RESTORED_ENCRYPTION_KEYS__
                  : null;
              const isMobileContext =
                isMobileEmbed ||
                detectMobileEmbed() ||
                Boolean(injectedEncryptionKeys && injectedEncryptionKeys.aesKeyBase64);
              if (!isMobileContext) {
                try {
                  const keyInfo = await runtimeAPI.getSecurityEncryptionKeyInfo();
                  if (keyInfo && keyInfo.publicKeyBase64 !== serverStoredClientKey) {
                    retryEncryptionBinding('client_key_mismatch');
                    return;
                  }
                } catch (keyError) {
                  console.warn('[RemoteChat] Failed to validate encryption keys:', keyError);
                }
              } else {
                console.log('[RemoteChat] Skipping encryption mismatch check for mobile embed');
              }
            }
          }

          setError(null);
          setConnectionNotice(null);
          clearRetryState();
          encryptionRepairAttemptedRef.current = false;
          missingDeviceVerificationRecoveryRef.current = false;
          setIsAuthenticated(true);
          setShowLoginDialog(false);
          setRequiresTwoFactor(false);
          setTwoFactorChallenge(null);
          setTwoFactorError(null);
          return;
        }

        const reason =
          typeof payload?.reason === 'string'
            ? payload.reason
            : typeof payload?.error === 'string'
              ? payload.error
              : null;
        const isTunnelUnreachable = reason === 'tunnel_unreachable';
        const requiresTwoFactorAuth =
          !isPublicChat &&
          !isTunnelUnreachable &&
          // If the server explicitly says requiresTwoFactor: false (e.g. managed device via env),
          // do not treat binding failure reasons as "2FA auth required". This prevents the 2FA
          // form from showing for managed devices during remote session repair/binding.
          // The server (with our managed bypass) will send false + reason for repair-only cases.
          (payload?.requiresTwoFactor === true ||
            (payload?.requiresTwoFactor !== false &&
              (reason === 'challenge_required' ||
                reason === 'missing_session' ||
                reason === 'invalid_session' ||
                reason === 'revoked' ||
                reason === 'expired' ||
                reason === 'no_encryption_key' ||
                reason === 'client_key_mismatch' ||
                reason === 'e2e_decrypt_failed' ||
                reason === 'signature_required' ||
                reason === 'invalid_signature' ||
                reason === 'signature_expired' ||
                reason === 'invalid_timestamp' ||
                reason === 'nonce_reused' ||
                reason === 'no_signing_key' ||
                reason === 'signing_key_missing')));

        if (
          !isPublicChat &&
          reason === 'no_encryption_key' &&
          payload?.serverEncryptionPublicKey &&
          !encryptionRepairAttemptedRef.current
        ) {
          encryptionRepairAttemptedRef.current = true;
          try {
            await runtimeAPI.setSecurityServerEncryptionPublicKey(
              String(payload.serverEncryptionPublicKey)
            );
            await runSessionValidation({ silent: true, bypassInFlightGuard: true });
            return;
          } catch (repairError) {
            console.warn('[RemoteChat] Failed to repair encryption keys:', repairError);
          }
        }

        if (requiresTwoFactorAuth) {
          const hasChallengePayload = Boolean(payload?.challenge);
          const isReconnectableReason = Boolean(reason && RECONNECTABLE_AUTH_REASONS.has(reason));
          const shouldKeepTwoFactorVisible = requiresTwoFactorRef.current;
          logRemoteAuthDiagnostic('grant_restore_result', {
            reason, status: response.status, hasChallenge: hasChallengePayload,
            forceReset: options?.forceChallengeReset === true,
            hadSession: Boolean(getRemoteSessionToken()), wasAuthenticated: isAuthenticatedRef.current,
            native: isMobileNativeRuntimeView(),
          });

          // Do not switch to the 2FA waiting screen on reconnectable auth errors when
          // the backend did not provide a challenge payload. These are commonly transient
          // desktop/tunnel hiccups and should stay on reconnect/retry flow.
          if (!hasChallengePayload && isReconnectableReason) {
            if (shouldKeepTwoFactorVisible) {
              setError(null);
              setConnectionNotice(DESKTOP_RECONNECT_NOTICE);
              setRequiresTwoFactor(true);
              setIsAuthenticated(false);
              setShowLoginDialog(false);
              setTwoFactorError('Connection interrupted. Retrying...');

              const didScheduleRetry = scheduleValidationRetry({
                reason: `reconnectable-auth-${reason}-sticky-two-factor`,
                responseStatus: response.status,
              });
              if (!didScheduleRetry && typeof window !== 'undefined') {
                validationRetryAttemptRef.current = 0;
                retryTimerRef.current = window.setTimeout(() => {
                  retryTimerRef.current = null;
                  void runSessionValidation({ silent: true });
                }, 1500);
              }
              return;
            }

            setRequiresTwoFactor(false);
            setTwoFactorChallenge(null);
            setTwoFactorError(null);
            setError(null);
            setConnectionNotice(DESKTOP_RECONNECT_NOTICE);

            const didScheduleRetry = scheduleValidationRetry({
              reason: `reconnectable-auth-${reason}`,
              responseStatus: response.status,
            });
            if (!didScheduleRetry && isAuthenticatedRef.current && typeof window !== 'undefined') {
              validationRetryAttemptRef.current = 0;
              retryTimerRef.current = window.setTimeout(() => {
                retryTimerRef.current = null;
                void runSessionValidation({ silent: true });
              }, 1500);
            }
            return;
          }

          // Remote chat no longer supports a "waiting for code" state. If the backend
          // claims 2FA is required, it must include an active challenge payload.
          if (!hasChallengePayload) {
            console.warn('[RemoteChatPage] 2FA required without challenge payload; retrying', {
              status: response.status,
              reason,
              forceReset: options?.forceChallengeReset === true,
            });

            if (shouldKeepTwoFactorVisible) {
              setError(null);
              setConnectionNotice(DESKTOP_RECONNECT_NOTICE);
              setRequiresTwoFactor(true);
              setIsAuthenticated(false);
              setShowLoginDialog(false);
              setTwoFactorError('Unable to refresh verification challenge. Retrying...');

              const didScheduleRetry = scheduleValidationRetry({
                reason: `missing-2fa-challenge-${reason ?? 'unknown'}-sticky-two-factor`,
                responseStatus: response.status,
              });
              if (!didScheduleRetry) {
                setTwoFactorError(
                  'Unable to start device verification. Request a new code and try again.'
                );
              }
              return;
            }

            setRequiresTwoFactor(false);
            setTwoFactorChallenge(null);
            setTwoFactorError(null);
            setError(null);
            setConnectionNotice(DESKTOP_RECONNECT_NOTICE);

            const didScheduleRetry = scheduleValidationRetry({
              reason: `missing-2fa-challenge-${reason ?? 'unknown'}`,
              responseStatus: response.status,
            });
            if (!didScheduleRetry) {
              setError('Unable to start device verification. Reload this page and try again.');
            }
            return;
          }

          if (
            isAuthenticatedRef.current &&
            reason &&
            RECONNECTABLE_AUTH_REASONS.has(reason) &&
            reconnectableAuthRetryRef.current < MAX_RECONNECTABLE_AUTH_RETRIES
          ) {
            reconnectableAuthRetryRef.current += 1;
            setError(null);
            setConnectionNotice(DESKTOP_RECONNECT_NOTICE);
            const didScheduleRetry = scheduleValidationRetry({
              reason: `reconnectable-auth-${reason}`,
              responseStatus: response.status,
            });
            if (!didScheduleRetry && typeof window !== 'undefined') {
              const delayMs = Math.min(1000 * reconnectableAuthRetryRef.current, 5000);
              retryTimerRef.current = window.setTimeout(() => {
                retryTimerRef.current = null;
                void runSessionValidation({ silent: true });
              }, delayMs);
            }
            return;
          }
          logRemoteAuthDiagnostic('verification_prompt', {
            reason: reason ?? 'active_challenge', status: response.status, hasChallenge: true,
            forceReset: options?.forceChallengeReset === true,
            hadSession: Boolean(getRemoteSessionToken()), wasAuthenticated: isAuthenticatedRef.current,
            native: isMobileNativeRuntimeView(),
          });
          reconnectableAuthRetryRef.current = 0;
          clearRetryState();
          if (
            reason === 'invalid_session' ||
            reason === 'revoked' ||
            reason === 'expired' ||
            reason === 'signature_required'
          ) {
            clearRemoteSessionToken();
            setRemoteSessionId(null);
          }

          setError(null);
          setRequiresTwoFactor(true);
          setIsAuthenticated(false);
          setShowLoginDialog(false);
          setTwoFactorCode('');
          setTwoFactorError(null);
          setVerifyingTwoFactor(false);

          const challengePayload = payload.challenge as TwoFactorChallengePayload;
          setTwoFactorChallenge(challengePayload);
          if (challengePayload.deviceLabel && challengePayload.deviceLabel.trim().length > 0) {
            setTwoFactorDeviceLabel(challengePayload.deviceLabel.trim());
          }

          if (reason === 'invalid_session') {
            setTwoFactorError('Session expired. Enter a new code to continue.');
          } else if (reason === 'no_encryption_key') {
            setTwoFactorError('Session encryption expired. Approve the device again.');
          } else if (reason === 'client_key_mismatch' || reason === 'e2e_decrypt_failed') {
            setTwoFactorError('Session encryption mismatch. Approve the device again.');
          } else if (reason === 'signature_required') {
            setTwoFactorError('Session keys are missing. Approve the device again.');
          }

          return;
        }

        if (payload?.requiresEmail === true && payload?.authenticated !== true) {
          clearRetryState();
          if (shouldPreserveRecentWorkspaceValidation(sessionIdParam)) {
            setError(null);
            setShowLoginDialog(false);
            setIsAuthenticated(true);
            return;
          }
          clearPublicApiKeyState();
          clearRemoteSessionToken();
          setRemoteSessionId(null);
          clearPublicChatAuthSessionId();
          setShowLoginDialog(canShowEmailLoginDialog);
          setIsAuthenticated(false);
          return;
        }

        if (payload?.authenticated === true) {
          clearRetryState();
          setError(null);
          setConnectionNotice(null);
          setIsAuthenticated(true);
          setShowLoginDialog(false);
          return;
        }

        clearRetryState();
        setIsAuthenticated(false);
        if (canShowEmailLoginDialog) {
          setShowLoginDialog(true);
        } else {
          const errorInfo = REMOTE_ACCESS_ERRORS.DESKTOP_UNREACHABLE;
          setError(`${errorInfo.title} ${errorInfo.message}`);
          setShowLoginDialog(false);
        }
      } catch (validationError) {
        console.error('Failed to validate remote chat session:', validationError);
        const isTimeout =
          validationError instanceof Error &&
          (validationError.name === 'AbortError' || validationError.name === 'TimeoutError');
        const isNetworkError =
          isTimeout ||
          (validationError instanceof TypeError && /fetch|network/i.test(validationError.message));
        const isLocalVanityRemoteRoute =
          typeof window !== 'undefined' &&
          (window.location.hostname.trim().toLowerCase().endsWith('.localhost') ||
            window.location.hostname.trim().toLowerCase().endsWith('.aglit.test') ||
            window.location.hostname.trim().toLowerCase().endsWith('.aglit.app')) &&
          isScopedRemoteChatRoute();

        if (isNetworkError && isLocalVanityRemoteRoute) {
          setError(null);
          setShowLoginDialog(false);
          setIsAuthenticated(true);
          setConnectionNotice(
            isTimeout ? 'Connection timed out. Retrying...' : 'Connection interrupted. Retrying...'
          );
          const didScheduleRetry = scheduleValidationRetry({
            reason: 'local-vanity-network-error',
            isTimeout,
          });
          if (!didScheduleRetry) {
            clearRetryState();
          }
          return;
        }

        if (isNetworkError) {
          const didScheduleRetry = scheduleValidationRetry({
            reason: 'network-error',
            isTimeout,
          });
          if (didScheduleRetry) {
            if (requiresTwoFactorRef.current) {
              setTwoFactorError(
                isTimeout ? 'Connection timed out. Retrying...' : 'Connection lost. Retrying...'
              );
            } else if (!isAuthenticatedRef.current && !isPublicChat) {
              setError(
                isTimeout ? 'Connection timed out. Retrying...' : 'Connection lost. Retrying...'
              );
            }
            return;
          }
          if (
            keepSessionAndRetry({
              reason: 'network-error',
              notice: isTimeout
                ? 'Connection timed out. Reconnecting in the background...'
                : 'Connection lost. Reconnecting in the background...',
            })
          ) {
            return;
          }
        }

        clearRetryState();

        if (requiresTwoFactorRef.current) {
          setTwoFactorError(
            isTimeout
              ? 'Connection timed out. Request a new code if this continues.'
              : 'Connection lost. Request a new code if this continues.'
          );
          return;
        }

        if (isNetworkError && isAuthenticatedRef.current) {
          // Preserve the existing chat view if we were already connected.
          setConnectionNotice(
            isTimeout
              ? 'Connection timed out. Retrying in the background...'
              : 'Connection lost. Retrying in the background...'
          );
          return;
        }

        setIsAuthenticated(false);
        setRequiresTwoFactor(false);
        if (canShowEmailLoginDialog) {
          setShowLoginDialog(true);
        } else {
          const errorInfo = REMOTE_ACCESS_ERRORS.DESKTOP_UNREACHABLE;
          setError(`${errorInfo.title} ${errorInfo.message}`);
          setShowLoginDialog(false);
        }
      } finally {
        validationInFlightRef.current = false;
        if (isInitialValidation) {
          setHasCompletedInitialAuthValidation(true);
        }
        if (!options?.silent) {
          setIsInitializing(false);
        }
      }
    },
    [
      remoteChatAuthPath,
      remoteRuntimeApiBasePath,
      remoteRouteDeviceId,
      isPublicChat,
      canShowEmailLoginDialog,
      syncRecoveredWorkspaceDeviceId,
      t,
      hasCompletedInitialAuthValidation,
      hasAuthorizedRouteHistory,
    ]
  );

  useEffect(() => {
    if (isPublicChat || !remoteRouteDeviceId) return;
    let updating = Boolean(readDesktopUpdate(remoteRouteDeviceId));
    return subscribeDesktopUpdates(() => {
      const next = Boolean(readDesktopUpdate(remoteRouteDeviceId));
      const finished = updating && !next;
      updating = next;
      if (finished && !isAuthenticatedRef.current) void runSessionValidation({ silent: true });
    });
  }, [isPublicChat, remoteRouteDeviceId, runSessionValidation]);

  useEffect(() => {
    return () => {
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      validationRetryAttemptRef.current = 0;
    };
  }, []);

  useEffect(() => {
    // Wait for signing key restoration from React Native before validating session
    // This prevents the race condition where session validation tries to sign requests
    // before keys are imported from SecureStore
    logRemoteChatDebug('initial-validation-effect', {
      pathname: typeof window !== 'undefined' ? window.location.pathname : null,
      sessionIdParam,
      signingKeysRestored,
      isMobileEmbed,
      mobileBridgeReady,
      bypassValidation: shouldBypassWorkspaceSessionValidation(),
    });
    if (hasAuthorizedRouteHistory || shouldBypassWorkspaceSessionValidation()) {
      setIsAuthenticated(true);
      setHasCompletedInitialAuthValidation(true);
      setIsInitializing(false);
      return;
    }
    if (!signingKeysRestored) {
      return;
    }
    if (isMobileEmbed && !mobileBridgeReady) {
      return;
    }
    void runSessionValidation();
  }, [runSessionValidation, signingKeysRestored, isMobileEmbed, mobileBridgeReady,
    hasAuthorizedRouteHistory]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      setMobileBridgeReady(true);
      return;
    }

    if (!detectMobileEmbed()) {
      setMobileBridgeReady(true);
      return;
    }

    const hasUsableMobileBridgeState = () => {
      const routeDeviceId = getRemoteDeviceId();
      return (
        (window as any).__AGLIT_MOBILE_BRIDGE_READY__ === true ||
        hasMobileRemoteAuthMaterial(routeDeviceId)
      );
    };

    if (hasUsableMobileBridgeState()) {
      setMobileBridgeReady(true);
      return;
    }

    const handleReady = () => {
      if (!hasUsableMobileBridgeState()) {
        return;
      }
      setMobileBridgeReady(true);
    };
    window.addEventListener('aglitMobileBridgeReady', handleReady);
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', handleReady);

    return () => {
      window.removeEventListener('aglitMobileBridgeReady', handleReady);
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', handleReady);
    };
  }, [isMobileEmbed]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleAuthRequired = (event: Event) => {
      if (shouldBypassWorkspaceSessionValidation()) {
        return;
      }
      const detail = (event as CustomEvent)?.detail || {};
      const reason = detail.reason as string | undefined;

      if (reason && REMOTE_ENCRYPTION_REPAIR_REASONS.has(reason)) {
        if (!requiresTwoFactorRef.current) {
          // Join normal validation while any verified binding is committing.
          void runSessionValidation({ silent: true });
        }
        return;
      }

      // If already showing 2FA form, don't process more auth events to prevent loops
      if (requiresTwoFactorRef.current) {
        console.log('[RemoteChatPage] Already showing 2FA form, ignoring auth event');
        return;
      }

      if (isPublicChat) {
        if (isScopedRemoteChatRoute()) {
          if (!hasCompletedInitialAuthValidation) {
            void runSessionValidation({ silent: true, bypassInFlightGuard: true });
            return;
          }
          if (shouldPreserveVerifiedWorkspaceSession()) {
            setShowLoginDialog(false);
            setError(null);
            setConnectionNotice(null);
            setIsAuthenticated(true);
            return;
          }
        }
        if (!hasCompletedInitialAuthValidation) {
          console.log(
            '[RemoteChatPage] Ignoring public auth-required event until initial auth validation completes'
          );
          return;
        }
        clearPublicChatAuthSessionId();
        clearPublicRuntimeApiKey();
        setIsAuthenticated(false);
        setRequiresTwoFactor(false);
        setShowLoginDialog(canShowEmailLoginDialog);
        setTwoFactorError(null);
        setTwoFactorChallenge(null);
        setError('Session expired. Verify your email again to continue.');
        return;
      }

      if (isAuthenticatedRef.current && reason && RECONNECTABLE_AUTH_REASONS.has(reason)) {
        setError(null);
        setConnectionNotice(DESKTOP_RECONNECT_NOTICE);
        void runSessionValidation({ silent: true });
        return;
      }

      // Transport and crypto errors are repair signals. Only a confirmed
      // challenge from validation can reopen device approval.
      // Unknown/auth-adjacent reasons are frequently transient stream or tunnel hiccups.
      // Validate first and let runSessionValidation decide whether 2FA is actually needed.
      setError(null);
      setConnectionNotice(DESKTOP_RECONNECT_NOTICE);
      void runSessionValidation({ silent: true });
    };

    const requestNativeVerification = () => {
      if ((window as any).__AGLIT_NATIVE_REVERIFICATION_DEVICE__ !== getRemoteDeviceId()) return;
      clearRemoteSessionToken();
      setRemoteSessionId(null);
      setIsAuthenticated(false);
      setShowLoginDialog(false);
      void runSessionValidation({ forceChallengeReset: true });
    };
    window.addEventListener('aglitNativeDeviceVerificationRequired', requestNativeVerification);
    window.addEventListener('remoteSessionAuthRequired', handleAuthRequired);
    return () => {
      window.removeEventListener('aglitNativeDeviceVerificationRequired', requestNativeVerification);
      window.removeEventListener('remoteSessionAuthRequired', handleAuthRequired);
    };
  }, [hasCompletedInitialAuthValidation, isPublicChat, runSessionValidation]);

  // Handle visibility change when switching between apps on mobile
  // This ensures the page refreshes its state when the user returns from another app
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }

    const handleVisibilityChange = () => {
      if (shouldBypassWorkspaceSessionValidation()) {
        return;
      }
      if (document.visibilityState === 'visible') {
        // Re-validate session and refresh data when page becomes visible again
        // Also retry if stuck on 2FA screen (requiresTwoFactor=true) to recover from transient errors
        if ((isAuthenticated || requiresTwoFactor) && !isInitializing) {
          console.log('[RemoteChatPage] Page became visible, refreshing session state');
          void runSessionValidation({ silent: true });
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [isAuthenticated, isInitializing, requiresTwoFactor, runSessionValidation]);

  const handleTwoFactorCodeChange = useCallback(
    (value: string) => {
      const digits = value.replace(/\D/g, '').slice(0, TWO_FACTOR_CODE_LENGTH);
      setTwoFactorCode(digits);
      setTwoFactorError(null);
      if (digits.length > lastTrackedTwoFactorLengthRef.current) {
        lastTrackedTwoFactorLengthRef.current = digits.length;
        trackRemoteEvent('remote_chat_two_factor_input', { code_length: digits.length });
      }
      if (digits.length < lastTrackedTwoFactorLengthRef.current) {
        lastTrackedTwoFactorLengthRef.current = digits.length;
      }
    },
    [trackRemoteEvent]
  );

  const handleTwoFactorDeviceLabelChange = useCallback((value: string) => {
    const trimmed = value.replace(/\s+/g, ' ').trimStart();
    setTwoFactorDeviceLabel(trimmed);
    deviceLabelRef.current = trimmed;
  }, []);

  const handleResendTwoFactor = useCallback(() => {
    trackRemoteEvent('remote_chat_two_factor_resend_click');
    setTwoFactorCode('');
    setTwoFactorError(null);
    setVerifyingTwoFactor(false);
    setRequestingNewCode(true);
    void (async () => {
      try {
        await runSessionValidation({ silent: true, forceChallengeReset: true });
      } catch (error) {
        console.error('Failed to request new two-factor code:', error);
        setTwoFactorError('Unable to send a new code. Please try again.');
      } finally {
        setRequestingNewCode(false);
      }
    })();
  }, [runSessionValidation, trackRemoteEvent]);

  const handleSubmitTwoFactor = useCallback(
    async (event?: FormEvent<HTMLFormElement>) => {
      event?.preventDefault();
      trackRemoteEvent('remote_chat_two_factor_submit');
      if (!twoFactorChallenge) {
        setTwoFactorError('Unable to verify yet. Request a new code and try again.');
        return;
      }

      const digits = twoFactorCode.replace(/\D/g, '').slice(0, TWO_FACTOR_CODE_LENGTH);
      if (digits.length !== TWO_FACTOR_CODE_LENGTH) {
        trackRemoteEvent('remote_chat_two_factor_failed', { reason: 'invalid_code_length' });
        setTwoFactorError('Enter the 6-digit code shown on your desktop.');
        return;
      }

      const resolvedLabel =
        twoFactorDeviceLabel.trim().length > 0
          ? twoFactorDeviceLabel.trim()
          : buildDefaultDeviceLabel();
      deviceLabelRef.current = resolvedLabel;

      try {
        setVerifyingTwoFactor(true);
        setTwoFactorError(null);

        const restoredSigningKeys = restoredSigningKeysRef.current;
        const usingRestoredSigningKeys =
          isMobileEmbed &&
          !!restoredSigningKeys?.publicKeyBase64 &&
          !!restoredSigningKeys?.algorithm;

        if (usingRestoredSigningKeys) {
          console.log('[RemoteChat] Using restored signing keys from native client');
        }

        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          ...(isPublicChat ? getRemotePublicApiAuthHeaders() : getRemoteUserAuthHeaders()),
          'X-Requested-With': 'XMLHttpRequest',
        };

        const clientInstanceId = clientInstanceIdRef.current ?? getRemoteSessionClientId();
        const deviceId = remoteRouteDeviceId || getRemoteDeviceId();
        const account = await fetchRemoteAuthenticatedAccountEmail();
        if (!deviceId || !account) throw new Error('Authenticated pairing scope unavailable');
        if (clientInstanceId) {
          headers['X-Aglit-Client-Instance'] = clientInstanceId;
        }
        headers['X-Aglit-Device-Label'] = resolvedLabel;

        const existingToken = getRemoteSessionToken();
        if (!isPublicChat && existingToken) {
          headers['X-Aglit-Remote-Session'] = existingToken;
        }

        let payload: any = null;
        try {
          const authResult = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
            clientInstanceId: clientInstanceId ?? getRemoteSessionClientId(),
            logPrefix: '[RemoteChat]',
            signingKeyExtractable: isMobileEmbed,
            signingKeyPreferredAlgorithm: isMobileEmbed ? 'RSA-SHA256' : undefined,
            externalSigningPublicKey: usingRestoredSigningKeys
              ? restoredSigningKeys?.publicKeyBase64
              : null,
            externalSigningKeyAlgorithm: usingRestoredSigningKeys
              ? restoredSigningKeys?.algorithm
              : null,
            request: async (authBody, { requestNonce }) => {
              return authenticateRemoteDevicePairing({ code: digits,
                binding: { deviceId, authenticatedEmail: account, challengeId: twoFactorChallenge.challengeId,
                  clientInstanceId, clientSigningPublicKey: authBody.signingPublicKey,
                  clientEncryptionPublicKey: authBody.encryptionPublicKey },
                request: async pairing => {
                  const controller = new AbortController();
                  const timeoutId = setTimeout(() => controller.abort(), 15000);
                  let response: Response;
                  try {
                    response = await fetch(remoteChatAuthPath, {
                      method: 'POST', credentials: 'include',
                      headers: { ...headers,
                        'X-Aglit-Bootstrap-Version': '2', 'X-Aglit-Bootstrap-Nonce': requestNonce },
                      body: JSON.stringify({ ...authBody, challengeId: twoFactorChallenge.challengeId,
                        deviceLabel: resolvedLabel, deviceId, pairing }), signal: controller.signal,
                    });
                  } finally { clearTimeout(timeoutId); }
                  const responseBodyText = await response.text();
                  const trimmedBody = responseBodyText.trim();
                  const nextPayload = trimmedBody.length > 0 ? JSON.parse(trimmedBody) : null;
                  payload = nextPayload;
                  return response.ok ? nextPayload : null;
                },
              });
            },
          });
          if (authResult?.payload && authResult.bootstrap) {
            payload = authResult.payload;
          } else if (payload?.authenticated) {
            payload = { authenticated: false, reason: 'pairing_failed' };
          }
        } catch {
          // Never treat an authenticated response as committed when identity or
          // key verification failed in the shared bootstrap manager.
          payload = { authenticated: false, reason: 'pairing_failed',
            message: 'Pairing failed. Check the code on the target computer or request a new code.' };
        }
        const responseMessage = sanitizeRemoteErrorMessage(
          payload && typeof payload?.message === 'string' ? payload.message : null
        );

        if (payload?.authenticated) {
          await runtimeAPI.applySecurityBootstrapPayload(payload, {
            logPrefix: '[RemoteChat]',
          });
          if (
            !payload.serverEncryptionPublicKey ||
            typeof payload.serverEncryptionPublicKey !== 'string'
          ) {
            setTwoFactorError('Server did not provide encryption key material.');
            setVerifyingTwoFactor(false);
            return;
          }

          setTwoFactorCode('');
          setTwoFactorError(null);
          setRequiresTwoFactor(false);
          setTwoFactorChallenge(null);
          setVerifyingTwoFactor(false);
          trackRemoteEvent('remote_chat_two_factor_success');
          await runSessionValidation({ silent: true });
          return;
        }

        const reason = payload?.reason ?? null;
        trackRemoteEvent('remote_chat_two_factor_failed', {
          reason: typeof reason === 'string' ? reason : 'unknown',
        });
        if (reason === 'invalid_code') {
          setTwoFactorError(responseMessage ?? 'Invalid code. Please try again.');
        } else if (
          reason === 'challenge_expired' ||
          reason === 'challenge_not_found' ||
          reason === 'challenge_revoked'
        ) {
          setTwoFactorError(responseMessage ?? 'Code expired. Request a new one.');
          void runSessionValidation({ silent: true });
        } else {
          setTwoFactorError(responseMessage ?? 'Unable to verify the code. Please try again.');
        }
      } catch (error) {
        console.error('Failed to verify two-factor code:', error);
        const isTimeout = error instanceof Error && error.name === 'AbortError';
        trackRemoteEvent('remote_chat_two_factor_failed', {
          reason: isTimeout ? 'timeout' : 'network_error',
        });
        setTwoFactorError(
          isTimeout
            ? 'Request timed out. Check your connection and try again.'
            : 'Unable to verify the code. Check your connection and try again.'
        );
      } finally {
        setVerifyingTwoFactor(false);
      }
    },
    [
      runSessionValidation,
      remoteChatAuthPath,
      remoteRouteDeviceId,
      twoFactorChallenge,
      twoFactorCode,
      twoFactorDeviceLabel,
      trackRemoteEvent,
    ]
  );

  // Remote chat should receive every active session update immediately across
  // user, public, and scoped workspace surfaces. Agent-scoped filtering is
  // legacy behavior and can hide valid follow-up sessions.
  useActiveSessionsStream(isAuthenticated);

  // Track connection state for reconnection indicator
  useActiveSessionsConnectionState();

  useEffect(() => {
    sessionIdParamRef.current = sessionIdParam;
  }, [sessionIdParam]);

  useEffect(() => {
    if (!hasParsedInitialUrlParamsRef.current && !sessionIdParam) {
      lastTrackedSessionIdRef.current = sessionIdParam;
      return;
    }
    if (sessionIdParam === lastTrackedSessionIdRef.current) {
      return;
    }
    trackRemoteEvent(
      sessionIdParam ? 'remote_chat_session_opened' : 'remote_chat_session_cleared',
      {
        session_id: sessionIdParam ?? undefined,
      }
    );
    lastTrackedSessionIdRef.current = sessionIdParam;
  }, [sessionIdParam, trackRemoteEvent]);

  const handleSessionIdChange = useCallback(
    (nextSessionId: string | null) => {
      const trimmed = typeof nextSessionId === 'string' ? nextSessionId.trim() : '';

      if (!trimmed) {
        let urlHasSessionId = false;
        let scopedRouteHasSessionId = false;
        if (typeof window !== 'undefined') {
          try {
            const routeState = matchRemoteRoute(window.location.pathname);
            urlHasSessionId =
              routeState.page === 'chat' &&
              typeof routeState.sessionId === 'string' &&
              routeState.sessionId.trim().length > 0;
            scopedRouteHasSessionId = routeState.matched && urlHasSessionId;
          } catch {
            // Ignore URL parse errors and fall through.
          }
        }

        // On scoped remote chat routes, the URL is the source of truth.
        // Ignore transient dialog clears while the route still points at a session.
        if (scopedRouteHasSessionId) {
          console.log(
            '[RemoteChatPage] Ignoring empty session update while scoped route has session',
            {
              pathname: typeof window !== 'undefined' ? window.location.pathname : null,
              currentSessionId: sessionIdParamRef.current,
            }
          );
          return;
        }

        // Ignore early empty updates while bootstrapping a session-backed chat.
        if (!hasObservedChatSessionIdRef.current && urlHasSessionId) {
          return;
        }

        const didClear = publishRemoteChatSessionId(sessionIdParamRef, setSessionIdParam, null);
        if (!didClear) {
          return;
        }
        const deviceId = getRemoteDeviceId();
        if (deviceId) {
          replaceRemoteRoute({
            deviceId,
            view: 'new-chat',
            sessionId: null,
          });
        }

        notifyRemoteChatSessionChanged(null, agent?.id || employeeId || null);
        return;
      }

      if (
        typeof window !== 'undefined' &&
        conflictsWithConcreteRemoteChatSession(
          window.location.pathname,
          trimmed,
          remoteRouteSessionId,
          sessionIdParamRef.current
        )
      ) {
        console.log('[RemoteChatPage] Ignoring stale session update that conflicts with route', {
          pathname: window.location.pathname,
          nextSessionId: trimmed,
          currentSessionId: sessionIdParamRef.current,
        });
        return;
      }

      hasObservedChatSessionIdRef.current = true;
      const didUpdate = publishRemoteChatSessionId(sessionIdParamRef, setSessionIdParam, trimmed);

      // Note: Do NOT update forkSessionId here. forkSessionId is only for forking FROM
      // an existing session. Setting it to the current session ID would cause every
      // follow-up message to create a new session (because handleStream checks if
      // existingSessionId === forkedFromSessionId and creates a new session if true).

      void launchPendingScenario(trimmed);

      if (!didUpdate) {
        return;
      }

      explicitSessionIdsRef.current.add(trimmed);
      const deviceId = getRemoteDeviceId();
      if (deviceId) {
        replaceRemoteRoute({
          deviceId,
          view: 'chat',
          sessionId: trimmed,
        });
      }

      notifyRemoteChatSessionChanged(trimmed, agent?.id || employeeId || null);
    },
    [
      agent?.id,
      employeeId,
      launchPendingScenario,
      remoteRouteSessionId,
      replaceRemoteRoute,
    ]
  );

  useEffect(() => {
    if (!agent || !pendingScenarioIdRef.current || !sessionIdParamRef.current) {
      return;
    }
    void launchPendingScenario(sessionIdParamRef.current);
  }, [agent, launchPendingScenario]);

  useEffect(() => {
    const onVisibilityChange = () => setRemoteNewChatLaunchGateVersion(version => version + 1);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  useEffect(() => {
    return () => {
      pendingRemoteNewChatLaunchRetryTimersRef.current.forEach(timerId => {
        window.clearTimeout(timerId);
      });
      pendingRemoteNewChatLaunchRetryTimersRef.current.clear();
    };
  }, []);
  useEffect(() => {
    const normalizedSessionId =
      typeof sessionIdParam === 'string' && sessionIdParam.trim().length > 0
        ? sessionIdParam.trim()
        : null;
    if (!normalizedSessionId || !isAuthenticated) {
      return;
    }

    let disposed = false;
    const postReplyResult = (
      pendingReply: MobilePendingSessionReply,
      status: 'sent' | 'failed',
      errorMessage?: string
    ) => {
      try {
        (window as any).ReactNativeWebView?.postMessage?.(
          JSON.stringify({
            type: 'mobileSessionReplyResult',
            status,
            replyId: pendingReply.id,
            responseKey: pendingReply.responseKey,
            sessionId: pendingReply.sessionId,
            ...(errorMessage ? { error: errorMessage } : {}),
          })
        );
      } catch {
        // The successful provider dispatch is authoritative even if native acknowledgement fails.
      }
    };

    const sendPendingReply = async () => {
      const pendingReply = readMobilePendingSessionReply(normalizedSessionId);
      if (
        !pendingReply ||
        disposed ||
        handledMobileSessionReplyIdsRef.current.has(pendingReply.id) ||
        mobileSessionReplyInFlightIdsRef.current.has(pendingReply.id)
      ) {
        return;
      }
      const replyEmployeeId = pendingReply.employeeId || agent?.id || employeeId;
      if (!replyEmployeeId) {
        return;
      }

      mobileSessionReplyInFlightIdsRef.current.add(pendingReply.id);
      const clientMessageId = `mobile-notification-reply-${pendingReply.id}`;
      const conversation = readPageConversation(normalizedSessionId);
      const hasOptimisticMessage = (conversation?.messages ?? []).some(
        message => message.clientMessageId === clientMessageId
      );
      if (!hasOptimisticMessage) {
        appendConversationMessage(normalizedSessionId, withLocalUserMessageIdentity({
          id: clientMessageId,
          clientMessageId,
          role: 'user',
          content: pendingReply.message,
          timestamp: new Date(),
          status: 'queued',
          metadata: {
            source: 'mobile_notification_reply',
            notificationReplyId: pendingReply.id,
          },
        }));
      }

      try {
        const sendResult = await getRuntimeAPI().sendMessage(
          pendingReply.message,
          replyEmployeeId,
          normalizedSessionId,
          {}
        );
        if (sendResult.success === false) {
          throw new Error('The reply was not accepted by the chat runtime');
        }
        if (sendResult.sessionId && sendResult.sessionId !== normalizedSessionId) {
          throw new Error('The reply was routed to a different chat session');
        }
        handledMobileSessionReplyIdsRef.current.add(pendingReply.id);
        useSessionConversationStore
          .getState()
          .markMessageAsSent(normalizedSessionId, clientMessageId);
        clearMobilePendingSessionReply(pendingReply.id);
        markOptimisticRemoteSessionActive(
          normalizedSessionId,
          replyEmployeeId,
          agent?.name ?? replyEmployeeId
        );
        postReplyResult(pendingReply, 'sent');
      } catch (sendError) {
        const errorMessage =
          sendError instanceof Error ? sendError.message : 'Failed to send notification reply';
        const storeState = useSessionConversationStore.getState();
        const currentConversation = readPageConversation(normalizedSessionId);
        if (currentConversation?.messages) {
          storeState.updateConversation(normalizedSessionId, {
            ...currentConversation,
            messages: currentConversation.messages.filter(
              message => message.clientMessageId !== clientMessageId
            ),
          });
        }
        setError(errorMessage);
        postReplyResult(pendingReply, 'failed', errorMessage);
      } finally {
        mobileSessionReplyInFlightIdsRef.current.delete(pendingReply.id);
      }
    };

    const handlePendingReply = () => {
      void sendPendingReply();
    };
    window.addEventListener('aglitMobileSessionReply', handlePendingReply);
    void sendPendingReply();
    return () => {
      disposed = true;
      window.removeEventListener('aglitMobileSessionReply', handlePendingReply);
    };
  }, [
    agent?.id,
    agent?.name,
    employeeId,
    appendConversationMessage,
    isAuthenticated,
    sessionIdParam,
  ]);

  useEffect(() => {
    const normalizedSessionId =
      typeof sessionIdParam === 'string' && sessionIdParam.trim().length > 0
        ? sessionIdParam.trim()
        : null;
    if (!normalizedSessionId || !isAuthenticated) {
      return;
    }

    const pendingLaunch = useRemoteNewChatLaunchStore.getState().peekLaunch(normalizedSessionId);
    // Only retry a failed handoff while its chat is actually visible. An initial
    // dispatch remains owned by NewChatPage, including across route navigation.
    if (
      !pendingLaunch ||
      pendingLaunch.dispatchState !== 'retryable' ||
      document.hidden ||
      !matchesRemoteNewChatLaunchScope(pendingLaunch, {
        sessionId: normalizedSessionId,
        deviceId: remoteRouteDeviceId,
        accountScopeKey: launchAccountScopeKey,
        employeeId: authenticatedScopeEmployeeId || agent?.id || employeeId,
      })
    ) {
      return;
    }
    if (pendingRemoteNewChatLaunchSessionIdRef.current === normalizedSessionId) {
      return;
    }

    if (!hasRemoteNewChatLaunchContent(pendingLaunch)) {
      useRemoteNewChatLaunchStore.getState().clearLaunch(normalizedSessionId);
      pendingRemoteNewChatLaunchRetryAttemptsRef.current.delete(normalizedSessionId);
      setRemoteNewChatLaunchGateVersion(version => version + 1);
      return;
    }
    const pendingLaunchEmployeeId = pendingLaunch.employeeId?.trim() || agent?.id || employeeId || null;
    if (!pendingLaunchEmployeeId) {
      console.warn(
        '[RemoteChatPage] Delaying pending remote new-chat launch until agent is loaded',
        {
          sessionId: normalizedSessionId,
        }
      );
      return;
    }

    pendingRemoteNewChatLaunchSessionIdRef.current = normalizedSessionId;
    setProcessingRemoteNewChatLaunchSessionId(normalizedSessionId);
    void (async () => {
      const launch = pendingLaunch;
      const trimmedMessage = launch.message.trim();
      const clientMessageId = launch.clientMessageId || `remote-new-chat-${normalizedSessionId}`;
      const hasMatchingOptimisticUserMessage = (initialSessionSnapshot?.messages ?? []).some(
        message =>
          message?.role === 'user' &&
          typeof message.content === 'string' &&
          message.content.trim() === trimmedMessage
      );
      const cachedLaunchConversation = readPageConversation(normalizedSessionId);
      const hasMatchingCachedUserMessage = (cachedLaunchConversation?.messages ?? []).some(
        message =>
          message?.role === 'user' &&
          typeof message.content === 'string' &&
          message.content.trim() === trimmedMessage
      );
      const shouldAppendOptimisticLaunchMessage = Boolean(
        clientMessageId &&
        trimmedMessage &&
        !hasMatchingOptimisticUserMessage &&
        !hasMatchingCachedUserMessage
      );

      if (shouldAppendOptimisticLaunchMessage && clientMessageId) {
        appendConversationMessage(
          normalizedSessionId,
          withLocalUserMessageIdentity({
            clientMessageId,
            role: 'user',
            content: trimmedMessage,
            timestamp: new Date(),
            status: 'queued',
            ...(Array.isArray(launch.attachments) && launch.attachments.length > 0
              ? {
                  attachments: launch.attachments as any,
                }
              : {}),
            metadata: {
              source: 'remote_new_chat_handoff',
            },
          }),
          { employeeId: pendingLaunchEmployeeId }
        );
      }

      let rollbackTurn: (() => void) | undefined;
      try {
        const runtimeApi = getRuntimeAPI();
        const launchEmployeeId =
          launch.employeeId?.trim() || pendingLaunchEmployeeId || agent?.id || employeeId || null;
        if (!launchEmployeeId) {
          throw new Error('Agent ID is required for pending remote new-chat launch');
        }
        rollbackTurn = beginOptimisticRemoteSessionTurn(
          normalizedSessionId,
          launchEmployeeId,
          agent?.name ?? launchEmployeeId
        );
        const sendResult = await runRemoteNewChatLaunchSend(normalizedSessionId, signal =>
          runtimeApi.sendMessage(launch.message, launchEmployeeId, normalizedSessionId, {
            attachments: launch.attachments ?? undefined,
            clientMessageId,
            deviceId: launch.deviceId,
            signal,
          })
        );
        if (sendResult.success === false) {
          throw new Error('Failed to send pending launch message');
        }
        if (sendResult.sessionId && sendResult.sessionId !== normalizedSessionId) {
          notifyRemoteChatSessionChanged(sendResult.sessionId, launchEmployeeId);
        }
        if (shouldAppendOptimisticLaunchMessage && clientMessageId) {
          useSessionConversationStore
            .getState()
            .markMessageAsSent(normalizedSessionId, clientMessageId);
        }
        setError(null);
        if (useRemoteNewChatLaunchStore.getState().peekLaunch(normalizedSessionId)) {
          void confirmNewChatProjectUse({ ...launch, clientMessageId }, runtimeApi,
            sendResult.sessionId ?? normalizedSessionId);
        }
        useRemoteNewChatLaunchStore.getState().clearLaunch(normalizedSessionId);
        pendingRemoteNewChatLaunchRetryAttemptsRef.current.delete(normalizedSessionId);
        setRemoteNewChatLaunchGateVersion(version => version + 1);
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        rollbackTurn?.();
        // Stopped by the person: nothing is queued any more.
        if (!useRemoteNewChatLaunchStore.getState().peekLaunch(normalizedSessionId)) return;
        const failedAttemptCount =
          (pendingRemoteNewChatLaunchRetryAttemptsRef.current.get(normalizedSessionId) ?? 0) + 1;
        pendingRemoteNewChatLaunchRetryAttemptsRef.current.set(
          normalizedSessionId,
          failedAttemptCount
        );
        // Encrypting the same file again right away would only time out again.
        const retryDelayMs = (error as { code?: unknown } | null)?.code === 'native_encryption_timeout'
          ? null
          : getRemoteNewChatLaunchRetryDelay(failedAttemptCount);
        console.error('[RemoteChatPage] Failed to send pending remote new-chat launch message:', {
          sessionId: normalizedSessionId,
          employeeId: launch.employeeId ?? agent?.id ?? employeeId ?? null,
          error: errorMessage,
          failedAttemptCount,
          retryDelayMs,
        });
        if (retryDelayMs !== null) {
          const existingTimerId =
            pendingRemoteNewChatLaunchRetryTimersRef.current.get(normalizedSessionId);
          if (existingTimerId !== undefined) {
            window.clearTimeout(existingTimerId);
          }
          const timerId = window.setTimeout(() => {
            pendingRemoteNewChatLaunchRetryTimersRef.current.delete(normalizedSessionId);
            setRemoteNewChatLaunchGateVersion(version => version + 1);
          }, retryDelayMs);
          pendingRemoteNewChatLaunchRetryTimersRef.current.set(normalizedSessionId, timerId);
        }
        setError(
          retryDelayMs === null
            ? `${errorMessage}. Keep this chat open. The message is sent again when you leave the app and return.`
            : `${errorMessage}. Retrying the queued message...`
        );
      } finally {
        pendingRemoteNewChatLaunchSessionIdRef.current = null;
        setProcessingRemoteNewChatLaunchSessionId(null);
      }
    })();
  }, [
    agent?.id,
    employeeId,
    appendConversationMessage,
    authenticatedScopeEmployeeId,
    launchAccountScopeKey,
    remoteRouteDeviceId,
    initialSessionSnapshot?.messages,
    isAuthenticated,
    notifyRemoteChatSessionChanged,
    remoteNewChatLaunchGateVersion,
    pendingLaunchState,
    sessionIdParam,
  ]);

  useEffect(() => {
    if (!employeeId || !isAuthenticated) {
      return;
    }
    if (!pendingScenarioIdRef.current) {
      return;
    }
    if (sessionIdParamRef.current) {
      return;
    }
    if (scenarioSessionInitInFlightRef.current) {
      return;
    }

    scenarioSessionInitInFlightRef.current = true;
    void (async () => {
      try {
        console.log('[RemoteChatPage] Initializing session for pending scenario', {
          employeeId,
          scenarioId: pendingScenarioIdRef.current,
        });
        const runtimeApi = getRuntimeAPI();
        const initResult = await runtimeApi.initSession({
          employeeId,
          context: sessionContextParam ?? undefined,
          remotelyInitiated: true,
          focus: false,
        });
        const nextSessionId =
          initResult && typeof initResult.sessionId === 'string' ? initResult.sessionId.trim() : '';
        console.log('[RemoteChatPage] Scenario session init result', {
          employeeId,
          scenarioId: pendingScenarioIdRef.current,
          hasSessionId: !!nextSessionId,
          sessionId: nextSessionId || null,
          success: (initResult as any)?.success ?? null,
        });
        if (nextSessionId) {
          handleSessionIdChange(nextSessionId);
        } else {
          console.warn('[RemoteChatPage] Scenario session init returned no sessionId', {
            employeeId,
            scenarioId: pendingScenarioIdRef.current,
            initResult,
          });
        }
      } catch (error) {
        console.warn('[RemoteChatPage] Failed to initialize session for pending scenario', {
          employeeId,
          scenarioId: pendingScenarioIdRef.current,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        scenarioSessionInitInFlightRef.current = false;
      }
    })();
  }, [employeeId, handleSessionIdChange, isAuthenticated, sessionContextParam]);

  useEffect(() => {
    if (!persistedSnapshotConfig) {
      return;
    }
    const hydrateCategory = (mapping: Record<string, PersistedSnapshotCollection> | undefined) => {
      if (!mapping) {
        return;
      }
      const store = useLiveStreamStore.getState();
      Object.entries(mapping).forEach(([sessionKey, collection]) => {
        const normalizedSessionId =
          typeof sessionKey === 'string' && sessionKey.trim().length > 0 ? sessionKey.trim() : null;
        if (!normalizedSessionId) {
          return;
        }
        const snapshots = normalizeSnapshotCollection(collection);
        const events: LiveStream[] = [];
        snapshots.forEach(snapshot => {
          const event = normalizeStreamSnapshot(snapshot);
          if (event) {
            events.push(event);
          }
        });
        if (events.length > 0) {
          store.hydrateStreams(normalizedSessionId, events, employeeId ?? undefined);
        }
      });
    };

    hydrateCategory(persistedSnapshotConfig.browserSnapshotsBySession);
    hydrateCategory(persistedSnapshotConfig.terminalSnapshotsBySession);
    hydrateCategory(persistedSnapshotConfig.desktopSnapshotsBySession);
  }, [persistedSnapshotConfig, employeeId]);

  useEffect(() => {
    const injectedConfig = (window as any).__PUBLIC_CHAT_CONFIG__ as
      | RemoteChatConfigPayload
      | undefined;
    if (injectedConfig) {
      setPersistedSnapshotConfig(injectedConfig);
    }
  }, []);

  useEffect(() => {
    if (!sessionIdParam) {
      return;
    }
    const desktopSnapshot = readPreferredRemoteChatDesktopSnapshot(sessionIdParam);
    if (!desktopSnapshot) {
      return;
    }
    useLiveStreamStore
      .getState()
      .hydrateStreams(
        sessionIdParam,
        [desktopSnapshot],
        desktopSnapshot.employeeId || employeeId || undefined
      );
  }, [employeeId, sessionIdParam]);

  useEffect(() => {
    const preferences = persistedSnapshotConfig?.preferences;
    const preferredSurface = initialSurface ?? readPreferredRemoteChatSurface(sessionIdParam);
    const hideToolUse = preferences?.hideToolUse === true;

    if (preferredSurface === 'terminal') {
      setStreamPreferencesOverride({
        browser: false,
        app: false,
        desktop: false,
        terminal: true,
        hideToolUse,
      });
      return;
    }

    if (preferredSurface === 'desktop') {
      setStreamPreferencesOverride({
        browser: true,
        app: true,
        desktop: true,
        terminal: false,
        hideToolUse,
      });
      return;
    }

    if (!preferences) {
      setStreamPreferencesOverride(null);
      return;
    }

    const showBrowser =
      typeof preferences.showBrowserStream === 'boolean'
        ? preferences.showBrowserStream
        : preferences.showDesktopStream !== false;
    const showTerminal = preferences.showTerminalStream !== false;

    setStreamPreferencesOverride({
      browser: showBrowser,
      terminal: showTerminal,
      hideToolUse,
    });
  }, [initialSurface, persistedSnapshotConfig?.preferences, sessionIdParam]);

  // Fetch chat config once on mount (config is static and doesn't change during session)
  useEffect(() => {
    if (!employeeId) {
      return;
    }

    if (!isAuthenticated) {
      return;
    }

    if (typeof window !== 'undefined' && isRemoteAccessPagePath(window.location.pathname)) {
      return;
    }

    const fetchChatConfig = async () => {
      try {
        if (isMobileNativeRuntimeView()) {
          const result = await getRuntimeAPI().getAgentChatConfig(employeeId);
          if (result?.success && result.chatConfig) setPersistedSnapshotConfig(result.chatConfig as RemoteChatConfigPayload);
          return;
        }
        const result = await executeTool({
          toolName: 'p1_chat',
          args: { action: 'get_config', employee_id: employeeId },
          x_aglit_ai_tool_reason: `Get chat config for ${employeeId} from Console`,
          employeeId,
        });

        console.log('[RemoteChatPage] fetchChatConfig result:', {
          success: result.success,
          defaultVoiceMode: (result.data as any)?.defaultVoiceMode,
          data: result.data,
        });

        if (result.success && result.data) {
          setPersistedSnapshotConfig(result.data as RemoteChatConfigPayload);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.toLowerCase().includes('404')) {
          console.warn(
            '[RemoteChat] Chat config endpoint unavailable for remote chat environment.'
          );
          return;
        }
        console.warn('[RemoteChat] Failed to load chat config:', error);
      }
    };

    void fetchChatConfig();
  }, [employeeId, isAuthenticated]);

  // Apply defaultVoiceMode from config only for public chats.
  useEffect(() => {
    console.log('[RemoteChatPage] defaultVoiceMode effect:', {
      hasExplicitModeParam: hasExplicitModeParamRef.current,
      defaultVoiceMode: persistedSnapshotConfig?.defaultVoiceMode,
      currentMode: chatModeParam,
    });
    if (hasExplicitModeParamRef.current) {
      console.log('[RemoteChatPage] Skipping - explicit mode param in URL');
      return; // URL param takes precedence over config default
    }
    if (!isPublicChat) {
      return;
    }
    if (persistedSnapshotConfig?.defaultVoiceMode === true) {
      console.log('[RemoteChatPage] Applying defaultVoiceMode: speak');
      setChatModeParam('voice');
    }
  }, [isPublicChat, persistedSnapshotConfig?.defaultVoiceMode]);

  useEffect(() => {
    const styleId = 'public-chat-custom-theme';
    const existing = document.getElementById(styleId);
    if (existing && existing.parentNode) {
      existing.parentNode.removeChild(existing);
    }

    const css = persistedSnapshotConfig?.customThemeCss;
    if (!css || typeof css !== 'string' || css.trim().length === 0) {
      return;
    }

    const styleElement = document.createElement('style');
    styleElement.id = styleId;
    styleElement.textContent = css;
    document.head.appendChild(styleElement);

    return () => {
      if (styleElement.parentNode) {
        styleElement.parentNode.removeChild(styleElement);
      }
    };
  }, [persistedSnapshotConfig?.customThemeCss]);

  useEffect(() => {
    auditRefreshTriggeredRef.current = false;
  }, [sessionIdParam]);

  useEffect(() => {
    if (typeof window === 'undefined' || !isPublicChat || !sessionIdParam || isAuthenticated) {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const auditEnabled = params.get('audit')?.trim() === '1';
    const auditToken = params.get('auditToken')?.trim() || null;
    if (!auditEnabled || !auditToken || auditRefreshTriggeredRef.current) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (auditRefreshTriggeredRef.current || isAuthenticatedRef.current) {
        return;
      }
      auditRefreshTriggeredRef.current = true;
      void deviceFetch(
        `${remoteRuntimeApiBasePath}/chats/${encodeURIComponent(sessionIdParam)}/audit-link/refresh`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({ auditToken }),
        }
      ).catch((error: unknown) => {
        console.warn('[RemoteChatPage] Failed to request audit-link refresh:', error);
      });
    }, 3000);

    return () => {
      window.clearTimeout(timer);
    };
  }, [isAuthenticated, isPublicChat, remoteRuntimeApiBasePath, sessionIdParam]);

  useEffect(() => {
    const activeSessionId = persistedSnapshotConfig?.activeSessionId;
    if (!activeSessionId || activeSessionId.trim().length === 0) {
      return;
    }

    const trimmed = activeSessionId.trim();
    explicitSessionIdsRef.current.add(trimmed);
    setSessionIdParam(prev => (prev && prev.trim().length > 0 ? prev : trimmed));
  }, [persistedSnapshotConfig?.activeSessionId]);

  useEffect(() => {
    if (!sessionIdParam) {
      return;
    }
    // Only treat the session as a fork source when an explicit fork parameter is present.
    // Otherwise, preserve the existing session so follow-up messages stay in the same session.
    if (!hasExplicitForkParamRef.current) {
      setForkSessionId(null);
    }
  }, [sessionIdParam]);

  useEffect(() => {
    const pathname = typeof window !== 'undefined' ? window.location.pathname || '' : '';
    const sessionEmployeeId = remoteRouteDeviceId
      ? authenticatedScopeEmployeeId
      : resolveRemoteConversationEmployeeId(
          pathname,
          authenticatedScopeEmployeeId ?? (typeof employeeId === 'string' ? employeeId : null),
          ((typeof agent?.id === 'string' && agent.id.trim().length > 0 ? agent.id.trim() : null) ??
            ((remoteResolvedContext?.resolvedEmployeeId ?? '').trim() || null) ??
            undefined) ||
            null
        );
    if (!sessionIdParam) {
      console.log('[RemoteChatPage] preload skipped', {
        reason: 'missing_session_id',
        pathname,
        sessionIdParam,
        sessionEmployeeId,
        employeeId,
        routeEmployeeId: remoteRouteEmployeeId,
      });
      setInitialSessionSnapshot(null);
      setIsInitialSessionSnapshotLoading(false);
      setIsInitialSessionSnapshotReady(true);
      return;
    }
    const placeholderEmployeeId = sessionEmployeeId ?? 'root-agent';
    if (!explicitSessionIdsRef.current.has(sessionIdParam)) {
      console.log('[RemoteChatPage] preload skipped', {
        reason: 'session_not_explicitly_routed',
        pathname,
        sessionIdParam,
        sessionEmployeeId,
        explicitSessionIds: Array.from(explicitSessionIdsRef.current),
      });
      setInitialSessionSnapshot(null);
      setIsInitialSessionSnapshotLoading(false);
      setIsInitialSessionSnapshotReady(true);
      return;
    }
    if (!isAuthenticated) {
      console.log('[RemoteChatPage] preload skipped', {
        reason: 'not_authenticated',
        pathname,
        sessionIdParam,
        sessionEmployeeId,
      });
      setIsInitialSessionSnapshotLoading(false);
      setIsInitialSessionSnapshotReady(true);
      return;
    }

    const authorizedSnapshot = routeHistory?.conversation;
    const hasMatchingRouteHistory =
      !isAuditMode &&
      !includeFullToolDataForAudit &&
      authorizedSnapshot?.id === sessionIdParam &&
      authorizedSnapshot.sessionContext?.deviceId === remoteRouteDeviceId;
    // Resolving employee metadata can rerun preload after the authorized page was
    // adopted. The same fresh receipt already covers this history window.
    if (
      hasMatchingRouteHistory &&
      routeHistory!.freshHistory &&
      consumedRouteHistoryRef.current === routeHistory
    )
      return;
    const canAdoptRouteHistory =
      hasMatchingRouteHistory && consumedRouteHistoryRef.current !== routeHistory;
    if (canAdoptRouteHistory) {
      consumedRouteHistoryRef.current = routeHistory;
      useSessionConversationStore.getState().updateConversation(sessionIdParam, authorizedSnapshot);
      setInitialSessionSnapshot(authorizedSnapshot);
      setHydratedConversationIdentity({
        sessionId: sessionIdParam,
        employeeId: authorizedSnapshot.employeeId,
        deviceId: remoteRouteDeviceId!,
      });
      setInitialSessionLoadError(null);
      setIsInitialSessionSnapshotReady(true);
      setIsInitialSessionSnapshotLoading(false);
      // The route check already fetched this page under current credentials.
      if (routeHistory!.freshHistory) return;
    }

    // The receipt above already proves access to this exact device/session. Selected
    // employee metadata may still belong to the previous device during a switch;
    // it must not hide authorized history or trigger another foreground load.
    // Reads without a matching receipt still wait for the selected transport scope.
    if (
      remoteRouteDeviceId &&
      remoteResolvedContext?.deviceId !== remoteRouteDeviceId
    ) {
      if (!hasMatchingRouteHistory) {
        setIsInitialSessionSnapshotLoading(true);
        setIsInitialSessionSnapshotReady(false);
      }
      return;
    }

    const preloadSnapshot = (previous: SessionConversation | null): SessionConversation => {
      const sameSession =
        previous && typeof previous.id === 'string' && previous.id.trim() === sessionIdParam.trim()
          ? previous
          : null;
      const cachedConversation = readPageConversation(sessionIdParam.trim());
      const cachedSameSession =
        cachedConversation &&
        typeof cachedConversation.id === 'string' &&
        cachedConversation.id.trim() === sessionIdParam.trim()
          ? cachedConversation
          : null;
      const seedConversation =
        (cachedSameSession?.messages?.length ?? 0) > (sameSession?.messages?.length ?? 0) ||
        (cachedSameSession?.toolExecutions?.length ?? 0) >
          (sameSession?.toolExecutions?.length ?? 0)
          ? cachedSameSession
          : sameSession;
      return buildSessionPlaceholderSnapshot(
        sessionIdParam,
        placeholderEmployeeId,
        agent?.name ?? placeholderEmployeeId,
        seedConversation
      );
    };

    // A concrete hosted route must not paint a placeholder as if it were authoritative history.
    // Keep the existing shell mounted while the bounded initial page hydrates.
    const shouldBlockOnInitialPreload = !canAdoptRouteHistory;
    setInitialSessionLoadError(null);
    setInitialSessionSnapshot(preloadSnapshot);
    setIsInitialSessionSnapshotReady(!shouldBlockOnInitialPreload);
    setIsInitialSessionSnapshotLoading(shouldBlockOnInitialPreload);

    // A pending send does not establish the authenticated conversation owner.
    // Hydrate in parallel with dispatch so the new chat can mount immediately;
    // waiting for dispatch here leaves its shell blank after the launch clears.

    let cancelled = false;
    const preloadController = new AbortController();
    setHistoryReconnectKey(null);
    const preloadConversation = async () => {
      try {
        const runtimeApi = getRuntimeAPI();
        logRemoteChatDebug('preload:start', {
          pathname,
          sessionIdParam,
          sessionEmployeeId,
          employeeId,
          routeEmployeeId: remoteRouteEmployeeId,
          shouldBlockOnInitialPreload,
        });
        const isTransientPreloadError = (error: unknown): boolean => {
          const status =
            typeof error === 'object' && error !== null && 'status' in error
              ? Number((error as { status?: unknown }).status)
              : NaN;
          // A just-dispatched conversation can precede its readable snapshot.
          // Retry the read within the existing budget; never retry auth denial
          // or a permanently removed (410) conversation as eventual consistency.
          if (status === 404 || status === 500 || status === 502 || status === 503 || status === 504) {
            return true;
          }

          const message =
            error instanceof Error ? error.message : typeof error === 'string' ? error : '';
          const normalized = message.toLowerCase();
          return (
            normalized.includes('enoent') ||
            normalized.includes('session not found') ||
            normalized.includes('remote agent returned an error')
          );
        };

        const loadConversation = async (): Promise<SessionConversation | null> => {
          const result = await runtimeApi.getChat(
            sessionIdParam,
            sessionEmployeeId,
            {
              ...(isAuditMode
                ? { includeFullToolData: includeFullToolDataForAudit, messageLimit: 50, toolExecutionLimit: 50 }
                : INITIAL_CHAT_HISTORY_READ),
            },
            remoteRouteDeviceId,
            { signal: preloadController.signal, timeoutMs: 15_000 }
          );
          if (result.success === false && isHistoryTransportFailure(result.error)) {
            throw new Error(String(result.error));
          }
          return (
            ((result as any)?.conversation as SessionConversation | undefined) ??
            ((result as any)?.chat as SessionConversation | undefined) ??
            null
          );
        };

        const maxAttempts = isRemoteAccessPagePath(pathname) ? 5 : 8;
        const baseRetryDelayMs = isRemoteAccessPagePath(pathname) ? 250 : 750;
        let conversation: SessionConversation | null = null;
        for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
          try {
            logRemoteChatDebug('preload:attempt', {
              sessionIdParam,
              sessionEmployeeId,
              attempt: attempt + 1,
              maxAttempts,
            });
            conversation = await readHistoryWithRecovery(loadConversation, {
              deviceId: remoteRouteDeviceId,
              signal: preloadController.signal,
              isCurrent: () => !cancelled,
              onReconnect: () => setHistoryReconnectKey(historyRouteKey),
            });
            logRemoteChatDebug('preload:success', {
              sessionIdParam,
              sessionEmployeeId,
              attempt: attempt + 1,
              hasConversation: Boolean(conversation),
            });
            break;
          } catch (error) {
            console.warn('[RemoteChatDebug] preload:attempt-failed', {
              sessionIdParam,
              sessionEmployeeId,
              attempt: attempt + 1,
              maxAttempts,
              error,
            });
            if (cancelled || (remoteRouteDeviceId && isHistoryTransportFailure(error)) ||
                !isTransientPreloadError(error) || attempt === maxAttempts - 1) {
              throw error;
            }
            const retryDelayMs = Math.min(baseRetryDelayMs * 2 ** attempt, 4_000);
            await new Promise(resolve => setTimeout(resolve, retryDelayMs));
          }
        }

        if (cancelled) {
          return;
        }
        if (conversation) {
          const loadedSessionId = typeof conversation.id === 'string' ? conversation.id.trim() : '';
          if (loadedSessionId !== sessionIdParam.trim()) {
            throw new Error(
              `conversation_identity_mismatch: requested ${sessionIdParam}, received ${loadedSessionId || 'missing'}`
            );
          }
          const ownerEmployeeId = conversation.employeeId?.trim();
          if (
            !ownerEmployeeId ||
            (sessionEmployeeId && ownerEmployeeId !== sessionEmployeeId)
          ) {
            throw new Error('conversation_identity_mismatch: missing or changed primary agent');
          }
          if (remoteRouteDeviceId) {
            const pendingLayout = useWebChatDockStore
              .getState()
              .chats.find(
                chat =>
                  chat.sessionId === loadedSessionId &&
                  chat.employeeId === ownerEmployeeId &&
                  chat.deviceId === remoteRouteDeviceId
              );
            if (pendingLayout)
              useWebChatDockStore.getState().updateChat(pendingLayout, {
              });
            setHydratedConversationIdentity({
              sessionId: loadedSessionId,
              employeeId: ownerEmployeeId,
              deviceId: remoteRouteDeviceId,
            });
          }
          const normalizedConversation = {
            ...conversation,
            agentName:
              normalizeRemoteAgentDisplayName(conversation.agentName) ??
              conversation.agentName ??
              agent?.name ??
              placeholderEmployeeId,
          };
          useSessionConversationStore
            .getState()
            .updateConversation(normalizedConversation.id, normalizedConversation);
          setInitialSessionSnapshot(normalizedConversation);
        } else {
          setInitialSessionSnapshot(preloadSnapshot);
        }
      } catch (error) {
        if (cancelled) {
          return;
        }
        const interruptedRefresh = hasMatchingRouteHistory &&
          !shouldRevokeChatRead(error) &&
          (chatReadReconnectDelay(error, 0) !== null || isHistoryTransportFailure(error));
        if (remoteRouteDeviceId && !interruptedRefresh) {
          revokeWarmChatRead(launchAccountScopeKey, remoteRouteDeviceId, sessionIdParam);
        }
        console.warn('[RemoteChatDebug] preload:failed', error);
        const retainedSnapshot = preloadSnapshot(initialSessionSnapshot);
        if (
          (retainedSnapshot.messages?.length ?? 0) > 0 ||
          (retainedSnapshot.toolExecutions?.length ?? 0) > 0
        ) {
          // A failed refresh must not unmount an already hydrated conversation.
          return;
        }
        const status =
          typeof error === 'object' && error !== null && 'status' in error
            ? Number((error as { status?: unknown }).status)
            : null;
        // A failed history read is not an empty conversation. Keep the failure scoped
        // to this route so navigation cannot inherit another conversation's error.
        setInitialSessionLoadError({
          sessionId: sessionIdParam,
          message: t(
            status === 404 || status === 410 ? 'common.error.notFound' : 'common.error.loadFailed'
          ),
        });
      } finally {
        logRemoteChatDebug('preload:finally', {
          sessionIdParam,
          sessionEmployeeId,
          cancelled,
        });
        if (!cancelled) {
          setHistoryReconnectKey(null);
          setIsInitialSessionSnapshotLoading(false);
          setIsInitialSessionSnapshotReady(true);
        }
      }
    };

    void preloadConversation();

    return () => {
      cancelled = true;
      preloadController.abort();
    };
  }, [
    routeHistory,
    launchAccountScopeKey,
    historyRetry,
    historyRouteKey,
    sessionIdParam,
    remoteRouteDeviceId,
    remoteResolvedContext?.deviceId,
    employeeId,
    agent?.id,
    agent?.name,
    isAuthenticated,
    remoteRouteEmployeeId,
    authenticatedScopeEmployeeId,
    remoteResolvedContext?.resolvedEmployeeId,
    isAuditMode,
    includeFullToolDataForAudit,
    t,
  ]);

  // Load agent info from API if not injected (fallback).
  // Always hydrate at least once per agent ID so wakeWords and provider settings
  // are fresh even when local cache restores a partial agent shape.
  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }

    const loadAgent = async () => {
      let attemptedEmployeeId: string | null = null;
      try {
        setIsInitializing(true);

        const pathParams = extractChatRouteParams(window.location.pathname);
        const derivedPathId = pathParams.employeeId;
        const workspaceFallbackEmployeeId = resolveRemoteConversationEmployeeId(
          window.location.pathname,
          remoteRouteSessionInitEmployeeId,
          (((remoteResolvedContext?.resolvedEmployeeId ?? '').trim() || null) ??
            undefined) ||
            null
        );
        const effectiveId = (
          (remoteRouteDeviceId
            ? authenticatedScopeEmployeeId
            : resolveRemoteConversationEmployeeId(
                window.location.pathname,
                derivedPathId ||
                  remoteRouteEmployeeId ||
                  authenticatedScopeEmployeeId ||
                  employeeId ||
                  readInjectedEmployeeId(),
                workspaceFallbackEmployeeId
              )) || ''
        ).trim();
        attemptedEmployeeId = effectiveId;

        if (!effectiveId) {
          if (
            isRemoteAccessPagePath(window.location.pathname) ||
            shouldBypassWorkspaceSessionValidation()
          ) {
            setError(null);
            setIsInitializing(false);
            return;
          }
          setIsInitializing(false);
          setError('Missing agent identifier in remote chat URL.');
          return;
        }

        const normalizedCurrentEmployeeId =
          typeof agent?.id === 'string' && agent.id.trim().length > 0 ? agent.id.trim() : null;
        const hasCurrentAgentWithVoiceConfig =
          normalizedCurrentEmployeeId === effectiveId &&
          typeof agent?.providerSettings?.chatProvider === 'string' &&
          agent.providerSettings.chatProvider.trim().length > 0 &&
          Array.isArray(agent?.wakeWords);
        if (hasCurrentAgentWithVoiceConfig) {
          fetchedEmployeeIdsRef.current.add(effectiveId);
          setError(null);
          setIsInitializing(false);
          return;
        }

        if (fetchedEmployeeIdsRef.current.has(effectiveId)) {
          setIsInitializing(false);
          return;
        }
        fetchedEmployeeIdsRef.current.add(effectiveId);

        setEmployeeId(effectiveId);

        const resolvedAgent = await getRuntimeAPI().getAgent(effectiveId);

        if (resolvedAgent) {
          const normalizedAgent = normalizeAgentForRemoteChat(resolvedAgent);
          const routeTitle = readRemoteChatTitleParam();
          const normalizedAgentName = (normalizedAgent?.name ?? '').trim();
          const shouldUseRouteTitle =
            Boolean(routeTitle) &&
            (!normalizedAgentName ||
              normalizedAgentName === effectiveId ||
              normalizedAgentName === attemptedEmployeeId ||
              normalizedAgentName.includes('@'));
          setAgent(
            shouldUseRouteTitle && normalizedAgent
              ? { ...normalizedAgent, name: routeTitle as string }
              : normalizedAgent
          );
          setError(null);
        } else {
          if (isRemoteAccessPagePath(window.location.pathname)) {
            const fallbackName = readRemoteChatTitleParam() || effectiveId;
            setAgent(
              normalizeAgentForRemoteChat({
                id: effectiveId,
                name: fallbackName,
                wakeWords: [],
              } as ApiAgent)
            );
            setError(null);
          }
          fetchedEmployeeIdsRef.current.delete(effectiveId);
        }
        setIsInitializing(false);
      } catch (error) {
        if (attemptedEmployeeId) {
          fetchedEmployeeIdsRef.current.delete(attemptedEmployeeId);
        }
        if (
          (isRemoteAccessPagePath(window.location.pathname) ||
            shouldBypassWorkspaceSessionValidation()) &&
          attemptedEmployeeId
        ) {
          console.log('Using remote chat fallback agent metadata:', {
            employeeId: attemptedEmployeeId,
            error: error instanceof Error ? error.message : String(error),
          });
          const fallbackName =
            (remoteResolvedContext?.resolvedAgentName ?? '').trim() ||
            'Assistant';
          const fallbackDescription =
            (remoteResolvedContext?.resolvedAgentShortDescription ?? '').trim() || undefined;
          setAgent(
            normalizeAgentForRemoteChat({
              id: attemptedEmployeeId,
              name: fallbackName,
              ...(fallbackDescription ? { description: fallbackDescription } : {}),
              wakeWords: [],
            } as ApiAgent)
          );
          setError(null);
          setIsInitializing(false);
          return;
        }
        console.error('Failed to load agent:', error);
        setError('Failed to load chat interface. Please check the URL and try again.');
        setIsInitializing(false);
      }
    };

    loadAgent();
  }, [
    isAuthenticated,
    agent,
    employeeId,
    authenticatedScopeEmployeeId,
    remoteResolvedContext?.resolvedEmployeeId,
    remoteResolvedContext?.resolvedAgentName,
    remoteResolvedContext?.resolvedAgentShortDescription,
    remoteRouteEmployeeId,
    remoteRouteSessionInitEmployeeId,
    remoteRouteDeviceId,
  ]);

  useEffect(() => {
    const pathname = typeof window !== 'undefined' ? window.location.pathname || '' : '';
    if (remoteRouteDeviceId) return;
    const fallbackEmployeeId = resolveRemoteConversationEmployeeId(
      pathname,
      remoteRouteSessionInitEmployeeId ||
        (typeof agent?.id === 'string' && agent.id.trim().length > 0 ? agent.id.trim() : null),
      (((remoteResolvedContext?.resolvedEmployeeId ?? '').trim() || null) ??
        undefined) ||
        null
    );
    if (!fallbackEmployeeId) {
      return;
    }
    setEmployeeId(prev => {
      const normalizedPrev = typeof prev === 'string' ? prev.trim() : '';
      if (!normalizedPrev) {
        return fallbackEmployeeId;
      }
      if (normalizedPrev === 'root-agent' && fallbackEmployeeId !== 'root-agent') {
        return fallbackEmployeeId;
      }
      return prev;
    });
  }, [
    agent?.id,
    authenticatedScopeEmployeeId,
    remoteResolvedContext?.resolvedEmployeeId,
    remoteRouteSessionInitEmployeeId,
    remoteRouteDeviceId,
  ]);

  // Get live streams for the current session (subscribe directly to the store)
  const [liveStreamMap, setLiveStreamMap] = useState<Record<string, LiveStream> | null>(() => {
    if (!sessionIdParam) {
      return null;
    }
    return useLiveStreamStore.getState().streams[sessionIdParam] ?? null;
  });

  useEffect(() => {
    if (!sessionIdParam) {
      setLiveStreamMap(null);
      return;
    }

    setLiveStreamMap(useLiveStreamStore.getState().streams[sessionIdParam] ?? null);

    const unsubscribe = useLiveStreamStore.subscribe(state => {
      const next = state.streams[sessionIdParam] ?? null;
      setLiveStreamMap(next);
    });

    return unsubscribe;
  }, [sessionIdParam]);

  const handleLoginSuccess = (payload?: CompanyEmailLoginSuccessPayload) => {
    if (payload?.authenticated !== true) {
      if (payload?.authenticated === false && payload.authenticatedEmail) {
        setShowLoginDialog(false);
        setIsAuthenticated(false);
        setError(null);
        void runSessionValidation({ bypassInFlightGuard: true });
      }
      return;
    }
    setShowLoginDialog(false);
    setIsAuthenticated(true);
  };

  const getLatestVisualFrameUrl = useCallback(
    (targetSessionId: string | null | undefined): string | null => {
      if (!targetSessionId || targetSessionId !== sessionIdParam) {
        return null;
      }
      if (!liveStreamMap) {
        return null;
      }

      const frames = Object.values(liveStreamMap)
        .flatMap(stream => stream?.frames ?? [])
        .filter(
          (frame): frame is VisualFrame =>
            Boolean(frame) &&
            typeof frame === 'object' &&
            (frame as { type?: string }).type === 'visual' &&
            typeof (frame as { path?: string }).path === 'string'
        );

      if (frames.length === 0) {
        return null;
      }

      frames.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
      const normalizedPath = buildSessionAssetUrl(frames[0].path);
      if (!normalizedPath) {
        return null;
      }
      const scopedPath = resolveScopedSecureMediaUrl(normalizedPath) ?? normalizedPath;
      try {
        return new URL(scopedPath, window.location.origin).toString();
      } catch {
        return scopedPath;
      }
    },
    [liveStreamMap, sessionIdParam]
  );

  useEffect(() => {
    const bridge = (window as any).ReactNativeWebView;
    if (!bridge || !activeSessions) {
      return;
    }

    const previousStatuses = sessionStatusRef.current;
    const previousThumbnails = sessionThumbnailRef.current;
    const nextStatuses: Record<string, string | undefined> = {};
    const nextThumbnails: Record<string, string | null | undefined> = {};

    Object.entries(activeSessions).forEach(([sessionId, session]) => {
      const currentStatus = session?.status;
      const previousStatus = previousStatuses[sessionId];
      nextStatuses[sessionId] = currentStatus;

      if (currentStatus !== 'ended') {
        return;
      }

      const thumbnailUrl = getLatestVisualFrameUrl(sessionId);
      const previousThumbnailUrl = previousThumbnails[sessionId] ?? null;
      nextThumbnails[sessionId] = thumbnailUrl;
      const hasNewThumbnail =
        typeof thumbnailUrl === 'string' &&
        thumbnailUrl.trim().length > 0 &&
        thumbnailUrl !== previousThumbnailUrl;

      if (previousStatus === 'ended' && !hasNewThumbnail) {
        return;
      }

      const message = {
        type: 'publicChatSessionStatus',
        payload: {
          sessionId,
          status: 'completed',
          employeeId: session?.employeeId ?? null,
          deviceId: session?.deviceId ?? null,
          agentName: session?.agentName ?? null,
          title: session?.title ?? null,
          completedAt: new Date().toISOString(),
          thumbnailUrl,
        },
      };

      try {
        bridge.postMessage(JSON.stringify(message));
      } catch (error) {
        console.error('Failed to post session status message to ReactNative WebView bridge', error);
      }
    });

    sessionStatusRef.current = nextStatuses;
    sessionThumbnailRef.current = nextThumbnails;
  }, [activeSessions, getLatestVisualFrameUrl]);

  const hasInitialSessionData =
    (initialSessionSnapshot?.messages?.length ?? 0) > 0 ||
    (initialSessionSnapshot?.toolExecutions?.length ?? 0) > 0;
  const currentPathname = typeof window !== 'undefined' ? window.location.pathname || '' : '';
  const hasHostedExistingChatRoute = Boolean(
    sessionIdParam && isRemoteAccessPagePath(currentPathname)
  );
  const resolvedEmployeeId = remoteRouteDeviceId
    ? authenticatedScopeEmployeeId
    : (normalizePrimaryAssistantEmployeeId(
        sessionConversation?.id === sessionIdParam ? sessionConversation.employeeId : null
      ) ??
      normalizePrimaryAssistantEmployeeId(
        initialSessionSnapshot?.id === sessionIdParam ? initialSessionSnapshot.employeeId : null
      ) ??
      (sessionIdParam
        ? null
        : (normalizePrimaryAssistantEmployeeId(employeeId) ??
          normalizePrimaryAssistantEmployeeId(remoteRouteSessionInitEmployeeId) ??
          normalizePrimaryAssistantEmployeeId(remoteResolvedContext?.resolvedEmployeeId ?? null) ??
          undefined)));
  // Once a concrete chat has resolved its agent, keep that identity stable across
  // non-destructive auth/bootstrap transitions. Letting a transient refresh clear the
  // agent remounts ChatDialog, which drops the draft, attachments, and input focus.
  const stableResolvedEmployeeIdRef = useRef<string | null>(null);
  const identityScope = JSON.stringify([
    launchAccountScopeKey,
    remoteRouteDeviceId,
    sessionIdParam,
  ]);
  const stableIdentityScopeRef = useRef(identityScope);
  if (stableIdentityScopeRef.current !== identityScope) {
    stableIdentityScopeRef.current = identityScope;
    stableResolvedEmployeeIdRef.current = null;
  }
  if (resolvedEmployeeId) {
    stableResolvedEmployeeIdRef.current = resolvedEmployeeId;
  }
  const chatShellEmployeeId = resolvedEmployeeId ?? stableResolvedEmployeeIdRef.current;
  const hasChatShellContent = Boolean(
    chatShellEmployeeId && (isAuthenticated || hasHostedExistingChatRoute)
  );
  const hasMainContent = hasChatShellContent;
  const isWaitingForSessionHydration = Boolean(
    sessionIdParam &&
    explicitSessionIdsRef.current.has(sessionIdParam) &&
    isAuthenticated &&
    hasMainContent &&
    !isInitialSessionSnapshotReady
  );
  const hasQueuedRemoteNewChatLaunch = useMemo(() => {
    const normalizedSessionId = sessionIdParam?.trim();
    return Boolean(normalizedSessionId && matchesRemoteNewChatLaunchScope(
      pendingLaunchState ?? useRemoteNewChatLaunchStore.getState().peekLaunch(normalizedSessionId),
      {
        sessionId: normalizedSessionId,
        deviceId: remoteRouteDeviceId,
        accountScopeKey: launchAccountScopeKey,
        employeeId: authenticatedScopeEmployeeId || remoteRouteEmployeeId,
      }
    ));
  }, [
    authenticatedScopeEmployeeId,
    launchAccountScopeKey,
    pendingLaunchState,
    remoteNewChatLaunchGateVersion,
    remoteRouteEmployeeId,
    remoteRouteDeviceId,
    sessionIdParam,
  ]);
  const showSessionLoading = Boolean(
    sessionIdParam &&
    explicitSessionIdsRef.current.has(sessionIdParam) &&
    (isInitialSessionSnapshotLoading || isWaitingForSessionHydration) &&
    !hasInitialSessionData &&
    !hasQueuedRemoteNewChatLaunch
  );
  const suppressEmbeddedLoadingChrome = embeddedPanel || isMobileEmbed || detectMobileEmbed();
  const canUseEmbeddedInitialContent = Boolean(
    suppressEmbeddedLoadingChrome &&
    isAuthenticated &&
    signingKeysRestored &&
    !(requiresTwoFactor && twoFactorChallenge) &&
    !showLoginDialog &&
    !error &&
    employeeId &&
    initialSessionSnapshot
  );
  const bootstrapLoading = resolveRemoteChatBootstrapLoading({
    sessionId: sessionIdParam,
    showLoginDialog,
    requiresTwoFactor,
    error,
    canUseEmbeddedInitialContent,
    hasChatShellContent,
    isInitializing,
    signingKeysRestored,
    isAuthenticated,
  });
  const showBootstrapLoading = bootstrapLoading !== null;
  const isProcessingRemoteNewChatLaunch = Boolean(
    sessionIdParam &&
    (hasQueuedRemoteNewChatLaunch || processingRemoteNewChatLaunchSessionId === sessionIdParam)
  );
  const mobilePendingInitialLaunch = useMemo(
    () => (sessionIdParam ? readMobilePendingNewChatLaunch(sessionIdParam) : null),
    [mobileBridgeReady, remoteNewChatLaunchGateVersion, sessionIdParam]
  );
  useEffect(() => {
    console.log('[RemoteChatPage] render loading gate', {
      pathname: typeof window !== 'undefined' ? window.location.pathname : null,
      isAuthenticated,
      employeeId,
      resolvedEmployeeId,
      sessionIdParam,
      hasInitialSessionData,
      hasChatShellContent,
      isInitialSessionSnapshotLoading,
      isInitialSessionSnapshotReady,
      isWaitingForSessionHydration,
      showSessionLoading,
      hasQueuedRemoteNewChatLaunch,
      isProcessingRemoteNewChatLaunch,
      showBootstrapLoading,
      showLoginDialog,
      requiresTwoFactor,
      error,
      remoteRouteEmployeeId,
      remoteRouteSessionInitEmployeeId,
      remoteResolvedContextEmployeeId: remoteResolvedContext?.resolvedEmployeeId ?? null,
      });
  }, [
    employeeId,
    error,
    hasChatShellContent,
    hasInitialSessionData,
    hasQueuedRemoteNewChatLaunch,
    isAuthenticated,
    isInitialSessionSnapshotLoading,
    isInitialSessionSnapshotReady,
    isProcessingRemoteNewChatLaunch,
    isWaitingForSessionHydration,
    authenticatedScopeEmployeeId,
    remoteResolvedContext?.resolvedEmployeeId,
    remoteRouteEmployeeId,
    remoteRouteSessionInitEmployeeId,
    remoteRouteDeviceId,
    requiresTwoFactor,
    resolvedEmployeeId,
    sessionIdParam,
    showBootstrapLoading,
    showLoginDialog,
    showSessionLoading,
  ]);
  const shouldUseStartupSplashLoader =
    !sessionIdParam &&
    !suppressEmbeddedLoadingChrome &&
    typeof document !== 'undefined' &&
    Boolean(document.getElementById('initial-startup-screen'));

  useEffect(() => {
    const splash = document.getElementById('initial-startup-screen');
    if (!splash) {
      return;
    }

    if (suppressEmbeddedLoadingChrome) {
      splash.remove();
      return;
    }

    if ((showSessionLoading || showBootstrapLoading) && !sessionIdParam) {
      return;
    }

    splash.classList.add('startup-hidden');
    const removeTimer = window.setTimeout(() => {
      splash.remove();
    }, 900);

    return () => {
      window.clearTimeout(removeTimer);
    };
  }, [sessionIdParam, showBootstrapLoading, showSessionLoading, suppressEmbeddedLoadingChrome]);

  const handleLeaveChat = () => {
    if (embeddedPanel && onEmbeddedClose) {
      onEmbeddedClose();
      return;
    }
    if (isMobileEmbed || detectMobileEmbed()) {
      handleMobileBack();
      return;
    }
    if (window.history.length > 1) {
      window.history.back();
      return;
    }
    if (!navigateWithinApp('/')) window.location.assign('/');
  };

  if (requiresTwoFactor && twoFactorChallenge) {
    const hasPendingChallenge = true;
    return (
      <div
        className="safe-area-container flex min-h-screen w-full items-center justify-center bg-[#fbfbfc] py-8 text-neutral-950"

      >
        <div className="aglit-accent-card w-full max-w-md space-y-6 rounded-3xl border border-neutral-200 bg-white/88 p-8 shadow-[0_24px_80px_-42px_rgba(15,23,42,0.38)] backdrop-blur-2xl">
          <div className="flex items-center gap-3">
            <span className="aglit-accent-chip flex h-11 w-11 items-center justify-center rounded-full">
              <ShieldCheck className="h-5 w-5" />
            </span>
            <div className="space-y-1">
              <h1 className="text-xl font-semibold text-neutral-950">
                {t('webApp.setupInstructions.verifyDevice')}
              </h1>
              <p className="text-xs text-neutral-500">
                {hasPendingChallenge
                  ? t('webApp.setupInstructions.enterOneTimeCode')
                  : t('webApp.sidebar.finishVerification')}
              </p>
            </div>
          </div>

          <div className="space-y-3 rounded-2xl border border-neutral-200 bg-neutral-50/80 p-4">
            <div className="flex items-center gap-2 text-neutral-800">
              <Monitor className="aglit-accent-icon h-4 w-4" />
              <p className="text-xs font-semibold uppercase tracking-[0.15em] text-neutral-500">
                Anywhere Access setup
              </p>
            </div>
            <ol className="space-y-2 text-sm text-neutral-600">
              <li className="flex items-start gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white text-xs font-semibold text-neutral-500 ring-1 ring-neutral-200">
                  1
                </span>
                <span>{t('webApp.setupInstructions.openDesktopApp')}</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white text-xs font-semibold text-neutral-500 ring-1 ring-neutral-200">
                  2
                </span>
                <span>{t('webApp.setupInstructions.goToSettings')}</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white text-xs font-semibold text-neutral-500 ring-1 ring-neutral-200">
                  3
                </span>
                <span>{t('webApp.setupInstructions.enableAnywhereAccess')}</span>
              </li>
            </ol>
          </div>

          <form className="space-y-6" onSubmit={handleSubmitTwoFactor}>
            {twoFactorChallenge?.challengeId && isConsoleViewerRequest() && (
              <p className="text-sm">Match request <strong>{requestReference(twoFactorChallenge.challengeId)}</strong> on the computer.</p>
            )}
            <OneTimeCodeField
              inputId={twoFactorCodeInputId}
              label={t('security.twoFactor.sixDigitCode')}
              value={twoFactorCode}
              onChange={handleTwoFactorCodeChange}
              resendLabel={t('security.twoFactor.sendNewCode')}
              resendPendingLabel={t('security.twoFactor.sending')}
              onResend={handleResendTwoFactor}
              resendDisabled={verifyingTwoFactor || requestingNewCode}
              resending={requestingNewCode}
              disabled={verifyingTwoFactor || !hasPendingChallenge}
              maxLength={TWO_FACTOR_CODE_LENGTH}
              labelClassName="text-neutral-500"
              resendClassName="aglit-accent-link"
              inputClassName="aglit-accent-input bg-white text-neutral-950"
            />

            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-[0.15em] text-neutral-500">
                {t('security.twoFactor.deviceName')}
              </label>
              <input
                type="text"
                placeholder={t('security.twoFactor.deviceNamePlaceholder')}
                value={twoFactorDeviceLabel}
                onChange={event => handleTwoFactorDeviceLabelChange(event.target.value)}
                disabled={verifyingTwoFactor || !hasPendingChallenge}
                className="aglit-accent-input w-full rounded-2xl border bg-white px-4 py-2.5 text-sm text-neutral-950 shadow-inner focus:outline-none disabled:opacity-60"
              />
              <p className="text-[11px] text-neutral-500">
                {t('security.twoFactor.deviceNameHelp')}
              </p>
            </div>

            {!hasPendingChallenge ? (
              <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-100">
                {t('webApp.sidebar.finishVerification')}
              </div>
            ) : null}

            {twoFactorError ? (
              <div className="rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-2 text-xs text-red-200">
                {twoFactorError}
              </div>
            ) : null}

            <button
              type="submit"
              disabled={verifyingTwoFactor || !hasPendingChallenge}
              className="aglit-accent-primary-button inline-flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-60"
            >
              {verifyingTwoFactor ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {t('security.twoFactor.verifying')}
                </>
              ) : (
                t('security.twoFactor.verifyAndConnect')
              )}
            </button>
          </form>

          <p className="text-[11px] text-neutral-500">{t('security.twoFactor.needCode')}</p>
        </div>
      </div>
    );
  }

  // Show error only if we have an error OR (no agent/employeeId AND not in any loading/auth state)
  // Don't show error if: initializing, showing login, showing 2FA, authenticated but loading agent, or waiting for signing keys
  const isLoadingAgent = isAuthenticated && !resolvedEmployeeId;
  const visibleError =
    error ??
    (initialSessionLoadError?.sessionId === sessionIdParam
      ? initialSessionLoadError.message
      : null);
  if (
    visibleError ||
    (!resolvedEmployeeId &&
      !showLoginDialog &&
      !isInitializing &&
      !requiresTwoFactor &&
      !isLoadingAgent &&
      signingKeysRestored)
  ) {
    return (
      <div
        className="safe-area-container min-h-screen w-full flex items-center justify-center bg-[#fbfbfc]"

      >
        <div className="text-center space-y-4 max-w-md mx-auto px-4">
          <div className="w-12 h-12 mx-auto bg-red-900/20 rounded-full flex items-center justify-center">
            <span className="text-2xl">⚠️</span>
          </div>
          <h1 className="text-xl font-semibold text-neutral-950">{t('common.error.loadFailed')}</h1>
          <p className="text-sm text-neutral-600">{visibleError || t('common.error.notFound')}</p>
          {initialSessionLoadError?.sessionId === sessionIdParam ? (
            <button type="button" onClick={() => setHistoryRetry(previous => previous + 1)}
              className="text-sm font-medium text-neutral-900 underline">
              {t('common.action.retry')}
            </button>
          ) : null}
          <div className="pt-2">
            <button
              type="button"
              onClick={handleLeaveChat}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-neutral-200 bg-neutral-950 px-12 py-3 min-w-[160px] text-lg font-semibold text-white shadow-sm transition hover:bg-neutral-800"
            >
              {t('common.action.back')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const rootContainerClassName = embeddedPanel
    ? 'aglit-new-chat-embedded-panel flex h-full min-h-0 max-h-full w-full flex-col overflow-hidden bg-transparent'
    : 'aglit-remote-chat-light-theme flex h-full min-h-0 max-h-full w-full flex-col overflow-hidden bg-[#fbfbfc]';
  const isRemoteWorkspaceStreamSurface =
    remoteRouteView === 'computer' || remoteRouteView === 'terminal';
  // A concrete chat session owns ChatDialog identity. Presentation changes between chat,
  // computer, and terminal must not remount it or tear down its persistent media subtree.
  const remoteChatDialogKey = JSON.stringify([
    launchAccountScopeKey,
    remoteRouteDeviceId,
    sessionIdParam ? chatShellEmployeeId : isRemoteWorkspaceStreamSurface ? null : chatShellEmployeeId,
    sessionIdParam ?? (isRemoteWorkspaceStreamSurface ? 'workspace-stream' : 'latest'),
  ]);
  const showInitialAuthOverlay =
    isPublicChat && !isScopedRemoteChatRoute() && !hasCompletedInitialAuthValidation;

  return (
    <div className={rootContainerClassName} >
      {historyReconnectKey === historyRouteKey ? (
        <p role="status" className="py-2 text-center text-sm text-neutral-600">
          Reconnecting to {agent?.name || 'computer'}…
        </p>
      ) : null}
      {showInitialAuthOverlay ? (
        <div className="fixed inset-0 z-[100003] flex items-center justify-center bg-[#fbfbfc]">
          <div className="aglit-remote-loading-mark" aria-label="Checking workspace access" />
        </div>
      ) : null}
      <CompanyEmailLoginDialog
        isOpen={
          canShowEmailLoginDialog &&
          showLoginDialog &&
          !isInitializing &&
          hasCompletedInitialAuthValidation
        }
        onSuccess={handleLoginSuccess}
      />
      {hasMainContent ? (
        <div
          className="flex flex-1 min-h-0 max-h-full flex-col overflow-hidden"
          onClickCapture={event => {
            if (compactDockChat && !(event.target as HTMLElement).closest('button')) {
              void useWebChatDockStore.getState().viewChatUpdate(compactDockChat);
            }
          }}
        >
          {!embeddedPanel && <h1 className="sr-only">Chat</h1>}
          <ChatDialog
            key={remoteChatDialogKey}
            isOpen={true}
            onClose={() => {
              onEmbeddedClose?.();
            }}
            employeeId={chatShellEmployeeId ?? ''}
            sessionId={sessionIdParam ?? null}
            deviceId={
              sessionIdParam
                ? hydratedConversationIdentity?.sessionId === sessionIdParam &&
                  hydratedConversationIdentity.deviceId === remoteRouteDeviceId
                  ? hydratedConversationIdentity.deviceId
                  : null
                : remoteRouteDeviceId
            }
            mode={chatModeParam}
            initialMessage={mobilePendingInitialLaunch?.message ?? ''}
            initialAttachments={mobilePendingInitialLaunch?.attachments ?? null}
            autoLaunch={Boolean(mobilePendingInitialLaunch?.message)}
            onAutoLaunchComplete={() => {
              if (sessionIdParam) {
                useRemoteNewChatLaunchStore.getState().clearLaunch(sessionIdParam);
                consumeMobilePendingNewChatLaunch(sessionIdParam);
                setRemoteNewChatLaunchGateVersion(version => version + 1);
              }
            }}
            initialSession={initialSessionSnapshot}
            conversationLoading={showSessionLoading}
            forkSessionId={forkSessionId}
            allowSessionActions={true}
            streamPreferencesOverride={streamPreferencesOverride ?? undefined}
            publicStreamSessionId={
              sessionIdParam
                ? null
                : (publicStreamSessionIdOverride ??
                  persistedSnapshotConfig?.activeSessionId ??
                  null)
            }
            hideToolEvents={isAuditMode ? false : streamPreferencesOverride?.hideToolUse === true}
            showHiddenMessagesOverride={isAuditMode ? true : undefined}
            agentConfigOverride={agent}
            useOverlayChrome={false}
            useCardChrome={false}
            containerClassName={
              embeddedPanel
                ? 'aglit-new-chat-embedded-chat aglit-remote-chat-layout flex flex-1 min-h-0 max-h-full bg-transparent'
                : 'aglit-remote-chat-layout flex flex-1 min-h-0 max-h-full bg-transparent'
            }
            hideHeader={embeddedPanel || Boolean(sessionIdParam)}
            headerOverride={
              compactDockChat ? (
                <div className="shrink-0">
                  <CompactChatHeader
                    chat={compactDockChat}
                    active={
                      deriveSessionActivityState(activeSessions[compactDockChat.sessionId] ?? {})
                        .isRunActive ||
                      compactDockChat.participants.some(participant => participant.isActive)
                    }
                    onMinimize={floatingChatViewport && !isMobileEmbed ? handleMinimizeCompactChat : undefined}
                    onClose={floatingChatViewport && !isMobileEmbed ? handleCloseCompactChat : undefined}
                    onBack={floatingChatViewport ? undefined : handleBackCompactChat}
                  />
                </div>
              ) : undefined
            }
            layout="public"
            initialRemoteSurface={
              embeddedPanel
                ? null
                : initialSurface === 'desktop'
                  ? 'computer'
                  : initialSurface === 'terminal'
                    ? 'terminal'
                    : initialSurface === 'file-editor'
                      ? 'file-editor'
                      : undefined
            }
            allowAgentNavigation={false}
            headerVariant="publicChat"
            suppressHeaderBorder={embeddedPanel || isMobileEmbed}
            suppressPublicStreamPane={embeddedPanel}
            onAvatarMonitorTargetChange={onAvatarMonitorTargetChange}
            additionalStreamPreview={additionalStreamPreview}
            onRequestStreamSelect={onRequestStreamSelect}
            onBack={embeddedPanel ? onEmbeddedClose : isMobileEmbed ? handleMobileBack : undefined}
            sessionContext={sessionContextParam}
            sessionApiConfig={sessionApiConfig}
            onSessionIdChange={handleSessionIdChange}
            onChatDeleted={handleChatDeleted}
            onModeChange={handleModeChange}
            voiceInputModeOverride="voice"
            allowAppCapture={true}
          />
        </div>
      ) : showBootstrapLoading ? (
        bootstrapLoading === 'conversation' ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 px-3 py-1">
              <button
                type="button"
                onClick={handleLeaveChat}
                className="min-h-11 rounded-lg px-3 text-sm font-medium text-neutral-700 hover:bg-neutral-100 focus-visible:outline focus-visible:outline-2"
              >
                {t('common.action.back')}
              </button>
            </div>
            <div className="flex min-h-0 flex-1" role="status" aria-live="polite">
              <EmployeeLoadingState />
            </div>
          </div>
        ) : shouldUseStartupSplashLoader && !suppressEmbeddedLoadingChrome ? (
          <div className="flex flex-1" aria-hidden="true" />
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <div
              className="aglit-remote-loading-mark"
              aria-label={
                isInitializing || !isAuthenticated
                  ? t('common.status.loading')
                  : t('webApp.loadingConversations')
              }
            />
          </div>
        )
      ) : null}
    </div>
  );
}
