import { useAvatarMonitorPlacement } from '@/components/chat/avatar/AvatarRoom';
import { EmployeeStreamThumbnail } from '../components/aglit/EmployeeStreamThumbnail';
import { useCodexVoiceAvailability } from '../hooks/useCodexVoiceAvailability';
import { isMobileNativeRuntimeView, isPrivateNativeRuntimeView, mobileNativeRuntimeBridge, mobileNativeRuntimeDeviceId, mobileNativeRuntimeVoiceAvailable } from '../api/private-native-runtime';
import { resolvedRemoteAssistantId } from '../utils/remoteAssistantReadiness';
import { nativeBrowserUi as p1_browserTools, nativeComputerUi as p1_desktopTools } from '../utils/native-control-ui';
import { focusLiveStreamPreviewTarget } from '../components/chat/tool-previews/preview-focus';
import type { RemoteHeaderDeviceOption } from '@/components/aglit/RemoteDeviceSelector';
import { RemoteEmployeeSelector } from '@/components/aglit/RemoteEmployeeSelector';
import { RemoteWorkspaceHeader } from '@/components/aglit/RemoteWorkspaceHeader';
import { RemoteWorkspaceLoadingState } from '@/components/aglit/RemoteWorkspaceLoadingState';
import { useMobileChatViewport } from '@/components/chat/shared/useMobileChatViewport';
import {
  type AglitWorkspaceDefaultStream,
  type AglitWorkspaceStartStream,
  isDefaultWorkspace,
  normalizePrimaryAssistantEmployeeId,
  resolveWorkspaceCanonicalId,
} from '@/components/aglit/aglitWorkspaceModel';
import { type AttachmentPayload, ROOT_EMPLOYEE_ID } from '@/components/chat/dialog/types';
import { compareStreamThumbnailOrder } from '@/components/chat/dialog/useLiveStreamUIHelpers';
import { useLiveStreams } from '@/components/chat/dialog/useLiveStreams';
import { CollapsedStreamPreview } from '@/components/chat/live-stream/CollapsedStreamPreview';
import { LiveStreamWindow } from '@/components/chat/live-stream/LiveStreamWindow';
import { AssignedDeviceSelectorHostContext } from '@/components/chat/live-stream/AssignedDeviceSelectorHostContext';
import { VmDisplayVisibilityContext } from '@/components/chat/live-stream/VmDisplayVisibilityContext';
import { isDemoDesktopStreamDevice } from '@/components/chat/live-stream/remoteDesktopInputControl';
import {
  useAssignedStreamDevices,
  useDeviceDesktopEmployeeId,
} from '@/components/chat/live-stream/useAssignedStreamDevices';
import {
  getWebRtcLiveStreamKey,
  requestWebRtcRetryForStream,
} from '@/components/chat/live-stream/webRtcLiveStreamState';
import {
  buildRemoteDesktopStreamSessionId,
  liveStreamSessionBelongsToRemoteDevice,
  resolveSelectedRemoteDesktopDeviceId,
} from '@/components/chat/remoteDesktopSessionIds';
import {
  buildRemoteAccessViewPath,
  getRemoteDeviceId,
  getRemoteUserEmail,
  getRemoteSessionClientId,
  getRemoteSessionId,
  getRemoteSessionToken,
  isRemoteAccessAuthReady,
  setRemoteUserEmail,
} from '@/config/api';
import { isElectronDesktopContext } from '@/config/app-execution-context';
import { matchRemoteRoute } from '@/config/remote-route-paths';
import { useActiveSessionsStream } from '@/hooks/useActiveSessionsStream';
import { useDocumentVisibility } from '@/hooks/useDocumentVisibility';
import { useIntervalRotation } from '@/hooks/useIntervalRotation';
import { useTaskEmployeeDirectory } from '@/hooks/useTaskEmployeeDirectory';
import { type Task as UITask, useTasks } from '@/hooks/useTasks';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useComputerBootstrapResources } from '@/hooks/useComputerBootstrapResources';
import { MYRA_PERSONALIZATION_EMPLOYEE_ID } from '@/personalization/personalization-tasks';
import { useAgentConfigStore } from '@/stores/agentConfigStore';
import { resolveTaskChatReturn, useTaskChatReturnStore } from '@/stores/taskChatReturnStore';
import {
  createReferencesBySlug,
  matchesWorkspace,
  matchesWorkspaceAgent,
  resolveManagedTaskSource,
} from '@/utils/aglitWorkspace';
import {
  buildRemoteEmployeeSelectionScopeKey,
  persistRemoteEmployeeSelection,
  readRemoteEmployeeSelection,
  resolveOpenChatStashEmployeeId,
  resolveRemoteEmployeeSelection,
} from '@/utils/remoteEmployeeSelection';

import React from 'react';
import { dispatchRemoteNewChatLaunch, handoffNewChatAttachments } from '../utils/handoffNewChatAttachments';

import type {
  ExamplePhraseWithTags,
  LiveStream,
  P1ChatConversationSummary,
  SessionConversation,
  SessionTodoItem,
  VisualFrame,
} from '@aglit-ai/types';
import {
  DEFAULT_AGENT_EXAMPLE_PHRASES,
  RuntimeApiEndpoint,
  WELL_KNOWN_APP_IDS,
  buildRemoteBrowserRoutePath,
  normalizeExamplePhraseList,
} from '@aglit-ai/types';
import { AlertTriangle, Globe2, Loader2, Mail, RefreshCw, X } from 'lucide-react';

import { NativeRuntimeAgentContext } from '../components/setup/CustomerHostAgentContext';
import { type SendMessageAttachmentInput, runtimeAPI } from '../api/runtime-api';
import { RecentConversationsPanel } from '../components/RecentConversationsPanel';
import { deriveQueuedTodoPendingCount } from '../components/chat/dialog/todoPendingCount';
import { chatPresentationTransitionName } from '../components/chat/multi-chat/chatPresentationTransition';
import { NewChatComposer } from '../components/chat/new-chat/NewChatComposer';
import { NewChatProjectCard } from '../components/chat/new-chat/NewChatProjectCard';
import { useNewChatProjectDirectory } from '../components/chat/new-chat/useNewChatProjectDirectory';
import {
  NewChatSubmissionPreview,
  NewChatSubmissionWindow,
  useNewChatSubmissionPreview,
  useNewChatSubmissionHandoff,
} from '../components/chat/new-chat/NewChatSubmissionPreview';
import {
  PENDING_NEW_CHAT_SESSION_KEY,
  normalizeTodos,
} from '../components/chat/new-chat/newChatUtils';
import { isFloatingChatViewport } from '../constants/responsiveLayout';
import {
  p1_livestreamTools,
  p1_terminalTools,
  p1_todoTools,
} from '../generated/tool-client';
import { isSelectedDeviceUnavailableError } from '../hooks/useRemoteAppBootstrap';
import { useRemoteWorkspaceSelection } from '../hooks/useRemoteWorkspaceSelection';
import { useToast } from '../hooks/useToast';
import { useAgentStore } from '../stores/agentStore';
import {
  type PendingAttachmentState,
  normalizePendingAttachments,
  useAttachmentStore,
  useAttachmentStorageKey,
  attachmentStorageKey as buildAttachmentStorageKey,
} from '../stores/attachmentStore';
import { useFocusedLiveStreamStore } from '../stores/focusedLiveStreamStore';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import { usePageStore } from '../stores/pageStore';
import { useProviderSettingsStore } from '../stores/providerSettingsStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import {
  matchesRemoteNewChatLaunchScope,
  useRemoteNewChatLaunchStore,
} from '../stores/remoteNewChatLaunchStore';
import { useRemoteResolvedContextStore } from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import {
  selectEmployeeConversation,
  useSessionConversationStore,
} from '../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import {
  type MiniChatDescriptor,
  miniChatIdentityKey,
  resolveMiniChatTitle,
  useWebChatDockStore,
} from '../stores/webChatDockStore';
import type { ApiAgent } from '../types/api';
import { collectConfiguredExamplePhraseStrings } from '../utils/configuredExamplePhrases';
import {
  detectMobileEmbed,
  hasMobileRemoteAuthMaterial,
  persistMobileComposerDraftToNative,
  requestMobileComposerDraftFromNative,
} from '../utils/mobileEmbed';
import {
  appendNewChatLaunchMessage,
  markNewChatLaunchMessageSent,
} from '../utils/newChatLaunchMessage';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';
import { openWindowedChat } from '../components/employeeChatLinkNavigation';
import { buildRemoteChatReturnRoute } from '../utils/remoteChatReturnRoute';
import {
  isRemoteScopedLocation,
  navigateToRemoteScopedChatSession,
  readPreferredRemoteChatSurface,
  setPreferredRemoteChatDesktopSnapshot,
  setPreferredRemoteChatSurface,
} from '../utils/remoteScopedNavigation';
import { authenticateRemoteSurface } from '../utils/remoteSurfaceAuthApi';
import {
  beginOptimisticRemoteSessionTurn,
  markOptimisticRemoteSessionActive,
} from '../utils/sessionStreaming';
import {
  isCompactStreamWindow,
  isSelectedStreamExpanded,
  shouldShowConversationTextOnly,
  shouldUseCompactStreamThumbnails,
} from './newChatCompactStreamViewport';

const loadChatDialog = () => import('../components/chat/dialog/ChatDialog').then(module => ({ default: module.ChatDialog }));
const ChatDialog = React.lazy(loadChatDialog);
const loadRemoteChatPage = () => import('../pages/RemoteChatPage').then(module => ({ default: module.RemoteChatPage }));
const RemoteChatPage = React.lazy(loadRemoteChatPage);
const TodoListDialog = React.lazy(() => import('../components/chat/shared/TodoListDialog').then(module => ({ default: module.TodoListDialog })));

const hasLiveStreamEntries = (streams: Record<string, LiveStream> | null | undefined): boolean =>
  Boolean(streams && Object.keys(streams).length > 0);

function openNativeMobileDesktop(stream: LiveStream | null | undefined): boolean {
  const nativeBrowser = stream?.type === 'browser' && stream.appId === 'app.aglit.mobile-browser' &&
    stream.streamId === 'mobile-browser' && stream.windowId === 'mobile-browser' &&
    stream.captureTransport === 'native-screenshot-frames';
  const bridge = isMobileNativeRuntimeView() && (stream?.type === 'desktop' || nativeBrowser) ? mobileNativeRuntimeBridge() : null;
  if (!bridge?.openComputer) return false;
  // Defer one microtask so mount-time launch effects cannot precede the
  // retained chat's presentation listener.
  queueMicrotask(() => {
    window.dispatchEvent(new CustomEvent('aglit:native-desktop-return-to-chat'));
    void bridge.openComputer!().catch(error => console.warn('[NewChatPage] Failed to open native computer:', error));
  });
  return true;
}

const NEW_CHAT_LIVE_STREAM_HYDRATION_TAIL = 8;
const DESKTOP_AUTOSTART_LEASE_TTL_MS = 30_000;
const DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const;
const MOBILE_COMPOSER_DRAFT_STORAGE_PREFIX = 'aglit.mobile.composer-draft.v2';

const buildMobileComposerDraftStorageKey = (
  accountScopeKey: string | null,
  deviceId: string | null
): string | null => {
  const normalizedAccount = accountScopeKey?.trim();
  const normalizedDeviceId = deviceId?.trim();
  if (!normalizedAccount || !normalizedDeviceId) {
    return null;
  }
  // Legacy device-only buckets have no account owner and must not be reassigned.
  return `${MOBILE_COMPOSER_DRAFT_STORAGE_PREFIX}:${encodeURIComponent(normalizedAccount)}:${encodeURIComponent(normalizedDeviceId)}`;
};

const readMobileComposerDraft = (storageKey: string | null): string => {
  if (typeof window === 'undefined' || !storageKey) {
    return '';
  }
  try {
    return window.localStorage.getItem(storageKey) ?? '';
  } catch {
    return '';
  }
};

const persistMobileComposerDraft = (storageKey: string | null, draft: string): void => {
  if (typeof window === 'undefined' || !storageKey) {
    return;
  }
  try {
    if (draft.length > 0) {
      window.localStorage.setItem(storageKey, draft);
    } else {
      window.localStorage.removeItem(storageKey);
    }
  } catch {
    // Draft persistence is best effort; the composer remains usable without storage.
  }
};

const getDesktopAutostartFailureRetryDelay = (failureCount: number): number =>
  DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS[
    Math.min(Math.max(0, failureCount - 1), DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS.length - 1)
  ];

const getCurrentPathChatSessionId = (): string | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const pathname = window.location.pathname || '';
  const route = matchRemoteRoute(pathname);
  const localChatPathMatch = /^\/chats\/([^/]+)\/?$/.exec(pathname);
  const encodedSessionId =
    route.page === 'chat' && route.sessionId ? route.sessionId : localChatPathMatch?.[1];
  if (!encodedSessionId) {
    return null;
  }
  let sessionId = encodedSessionId;
  try {
    sessionId = decodeURIComponent(encodedSessionId);
  } catch {
    // Preserve the raw path segment if it is not valid percent-encoding.
  }
  const trimmed = sessionId.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const createDesktopAutostartOwnerId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `owner-${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

const getDesktopAutostartLeaseKey = ({
  deviceId,
}: {
  employeeId?: string;
  deviceId: string;
}): string =>
  // Capture is a physical device/display resource. Agent, workspace, and chat
  // identifiers authorize a request; they must not create distinct publishers
  // or cross-tab start leases for the same screen.
  `aglit:new-chat:desktop-autostart:${deviceId || 'device'}:display-1`;

const acquireDesktopAutostartLease = (key: string, ownerId: string): boolean => {
  if (typeof window === 'undefined') {
    return true;
  }
  try {
    const now = Date.now();
    const existingRaw = window.localStorage.getItem(key);
    if (existingRaw) {
      const existing = JSON.parse(existingRaw) as { ownerId?: unknown; expiresAt?: unknown };
      const existingOwner = typeof existing.ownerId === 'string' ? existing.ownerId : '';
      const existingExpiresAt =
        typeof existing.expiresAt === 'number' && Number.isFinite(existing.expiresAt)
          ? existing.expiresAt
          : 0;
      if (existingOwner && existingExpiresAt > now) {
        return false;
      }
    }
    window.localStorage.setItem(
      key,
      JSON.stringify({ ownerId, expiresAt: now + DESKTOP_AUTOSTART_LEASE_TTL_MS })
    );
    const confirmed = JSON.parse(window.localStorage.getItem(key) || '{}') as {
      ownerId?: unknown;
    };
    return confirmed.ownerId === ownerId;
  } catch {
    return true;
  }
};

const getDesktopAutostartLeaseRetryDelay = (key: string): number => {
  if (typeof window === 'undefined') {
    return 0;
  }
  try {
    const existing = JSON.parse(window.localStorage.getItem(key) || '{}') as {
      expiresAt?: unknown;
    };
    const expiresAt =
      typeof existing.expiresAt === 'number' && Number.isFinite(existing.expiresAt)
        ? existing.expiresAt
        : Date.now();
    return Math.max(50, Math.min(DESKTOP_AUTOSTART_LEASE_TTL_MS + 50, expiresAt - Date.now() + 50));
  } catch {
    return 50;
  }
};

const releaseDesktopAutostartLease = (key: string, ownerId: string): void => {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const existing = JSON.parse(window.localStorage.getItem(key) || '{}') as {
      ownerId?: unknown;
    };
    if (existing.ownerId === ownerId) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore localStorage errors; the lease is best-effort cross-tab coordination.
  }
};

const isDesktopLiveStream = (stream: LiveStream | null | undefined): boolean =>
  Boolean(
    stream &&
    (stream.appId === WELL_KNOWN_APP_IDS.DESKTOP ||
      stream.type === 'desktop' ||
      stream.streamId === 'display-1')
  );

const isNewChatStreamDebugLoggingEnabled = (): boolean => {
  if (process.env.NODE_ENV === 'development') {
    return true;
  }
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    return (
      window.localStorage?.getItem('aglit:live-stream-debug') === '1' ||
      (window as typeof window & { __AGLIT_LIVE_STREAM_DEBUG_LOGS__?: boolean })
        .__AGLIT_LIVE_STREAM_DEBUG_LOGS__ === true
    );
  } catch {
    return false;
  }
};

const getNewChatDebugLatestVisualFrame = (stream: LiveStream | null | undefined) => {
  const frames = stream?.frames ?? [];
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index];
    if (frame?.type === 'visual') {
      return {
        path: (frame as VisualFrame).path ?? null,
        timestamp: frame.timestamp ?? null,
      };
    }
  }
  return { path: null, timestamp: null };
};

const summarizeNewChatStreamForDebug = (stream: LiveStream | null | undefined) => {
  if (!stream) {
    return null;
  }
  const latestVisualFrame = getNewChatDebugLatestVisualFrame(stream);
  return {
    streamId: stream.streamId,
    sessionId: stream.sessionId ?? null,
    employeeId: stream.employeeId ?? null,
    appId: stream.appId ?? null,
    appName: stream.appName ?? null,
    windowId: stream.windowId ?? null,
    windowName: stream.windowName ?? null,
    tabId: stream.tabId ?? null,
    tabName: stream.tabName ?? null,
    type: stream.type ?? null,
    status: stream.status ?? null,
    displayName: stream.displayName ?? null,
    alias: stream.alias ?? null,
    frameCount: stream.frames?.length ?? 0,
    visualFrameCount: stream.frames?.filter(frame => frame.type === 'visual').length ?? 0,
    latestVisualFramePath: latestVisualFrame.path,
    latestVisualFrameTimestamp: latestVisualFrame.timestamp,
    updatedAt: stream.updatedAt ?? null,
  };
};

const debugNewChatStreams = (source: string, payload: Record<string, unknown>): void => {
  if (!isNewChatStreamDebugLoggingEnabled()) {
    return;
  }
  console.debug(`[NewChatPage] ${source}`, payload);
};

type WorkspaceConfiguredStream = (AglitWorkspaceDefaultStream | AglitWorkspaceStartStream) & {
  id: string;
  displayName: string;
  startScript?: AglitWorkspaceStartStream['startScript'];
};

const isWorkspaceConfiguredStream = (value: unknown): value is WorkspaceConfiguredStream => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.id === 'string' && typeof record.displayName === 'string';
};

const getConfiguredStreamLabel = (stream: WorkspaceConfiguredStream): string =>
  stream.displayName.trim() || stream.id;

const getConfiguredStreamBrowserProfileId = (
  stream: WorkspaceConfiguredStream
): string | undefined =>
  typeof stream.browserProfileId === 'string' && stream.browserProfileId.trim().length > 0
    ? stream.browserProfileId.trim()
    : undefined;

const getConfiguredStreamKind = (stream: Pick<WorkspaceConfiguredStream, 'type'>): string =>
  typeof stream.type === 'string' ? stream.type.trim() : '';

const isTerminalLikeLiveStream = (stream: LiveStream | null | undefined): boolean => {
  if (!stream) {
    return false;
  }
  const streamRecord = stream as LiveStream & {
    terminalSessionId?: unknown;
  };
  return (
    stream.type === 'terminal' ||
    stream.type === 'terminal-log' ||
    stream.appId === WELL_KNOWN_APP_IDS.TERMINAL ||
    Boolean(streamRecord.terminalSessionId)
  );
};

const isBrowserLikeLiveStream = (stream: LiveStream | null | undefined): boolean =>
  Boolean(stream && !isTerminalLikeLiveStream(stream) && stream.type === 'browser');

const isAppLikeLiveStream = (stream: LiveStream | null | undefined): boolean =>
  Boolean(stream && !isTerminalLikeLiveStream(stream) && stream.type === 'app');

const getDesktopStreamStartErrorMessage = (error: unknown): string =>
  error instanceof Error && error.message
    ? error.message
    : typeof error === 'string' && error.trim()
      ? error.trim()
      : 'Unable to start the desktop stream.';

const isQuietDesktopStreamAutostartError = (error: unknown): boolean => {
  const message = getDesktopStreamStartErrorMessage(error).toLowerCase();
  return (
    /no connected displays were detected/i.test(message) ||
    message.includes('unable to start the desktop stream') ||
    message.includes('live stream unavailable') ||
    message.includes('failed to fetch') ||
    message.includes('load failed') ||
    message.includes('network') ||
    message.includes('tunnel') ||
    message.includes('not reachable') ||
    message.includes('connection')
  );
};

const isStartScriptObject = (
  value: unknown
): value is AglitWorkspaceStartStream['startScript'] & {
  id?: string;
  command?: string;
  macCommand?: string;
  windowsCommand?: string;
  linuxCommand?: string;
  cwd?: string;
  macCwd?: string;
  windowsCwd?: string;
  linuxCwd?: string;
  healthCheckUrl?: string;
  ptyId?: string;
  processId?: string;
  sourceProcessId?: string;
} => Boolean(value && typeof value === 'object' && !Array.isArray(value));

const getConfiguredStreamUrl = (stream: WorkspaceConfiguredStream): string | null => {
  const candidates = [stream.url, stream.website];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && /^https?:\/\//i.test(candidate.trim())) {
      return candidate.trim();
    }
  }
  return null;
};

const getStartScriptHealthCheckUrl = (
  script: NonNullable<AglitWorkspaceStartStream['startScript']>
): string | null => {
  if (!isStartScriptObject(script)) {
    return null;
  }
  return typeof script.healthCheckUrl === 'string' && script.healthCheckUrl.trim()
    ? script.healthCheckUrl.trim()
    : null;
};

const getToolPayload = (result: { data?: unknown; raw?: unknown }): Record<string, unknown> => {
  if (result.data && typeof result.data === 'object') {
    return result.data as Record<string, unknown>;
  }
  if (result.raw && typeof result.raw === 'object') {
    const rawRecord = result.raw as { _meta?: unknown; content?: unknown };
    const meta = rawRecord._meta;
    if (meta && typeof meta === 'object') {
      const metaRecord = meta as Record<string, unknown>;
      const nestedResult = metaRecord.result;
      if (nestedResult && typeof nestedResult === 'object') {
        return nestedResult as Record<string, unknown>;
      }
      return metaRecord;
    }
    if (Array.isArray(rawRecord.content)) {
      for (const part of rawRecord.content) {
        if (!part || typeof part !== 'object') {
          continue;
        }
        const text = (part as { text?: unknown }).text;
        if (typeof text !== 'string' || !text.trim().startsWith('{')) {
          continue;
        }
        try {
          const parsed = JSON.parse(text) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          // Some tools return human-readable text; ignore non-JSON content.
        }
      }
    }
  }
  return {};
};

const normalizeToolIdValue = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
};

const normalizeComparableUrl = (value: string): string => {
  try {
    const url = new URL(value);
    url.hash = '';
    if (url.pathname === '/') {
      url.pathname = '';
    }
    return url.toString().replace(/\/$/, '');
  } catch {
    return value.trim().replace(/\/$/, '');
  }
};

const urlsMatchForWorkspaceStream = (left: string, right: string): boolean => {
  const normalizedLeft = normalizeComparableUrl(left);
  const normalizedRight = normalizeComparableUrl(right);
  return normalizedLeft === normalizedRight || normalizedLeft.startsWith(`${normalizedRight}/`);
};

const getMatchingBrowserTabFromListPayload = (
  payload: Record<string, unknown>,
  url: string
): { tabId?: string; windowId?: string; url?: string; title?: string } | null => {
  const tabs = Array.isArray(payload.tabs) ? payload.tabs : [];
  for (const rawTab of tabs) {
    if (!rawTab || typeof rawTab !== 'object') {
      continue;
    }
    const tab = rawTab as Record<string, unknown>;
    const tabUrl = typeof tab.url === 'string' ? tab.url.trim() : '';
    if (!tabUrl || !urlsMatchForWorkspaceStream(tabUrl, url)) {
      continue;
    }
    return {
      tabId: normalizeToolIdValue(tab.tabId) || undefined,
      windowId: normalizeToolIdValue(tab.windowId) || undefined,
      url: tabUrl,
      title: typeof tab.title === 'string' && tab.title.trim() ? tab.title.trim() : undefined,
    };
  }
  return null;
};

const configuredStreamHasLiveMatch = (
  configuredStream: WorkspaceConfiguredStream,
  liveStreams: LiveStream[]
): boolean => {
  const configuredKind = getConfiguredStreamKind(configuredStream);
  if (configuredKind === 'desktop') {
    return liveStreams.some(stream => isDesktopLiveStream(stream));
  }
  const isVisualConfiguredStream = configuredKind === 'browser' || configuredKind === 'app';
  const configuredId = configuredStream.id.trim();
  const configuredLabel = getConfiguredStreamLabel(configuredStream);
  const configuredAlias = configuredStream.alias?.trim();
  const configuredAppId = configuredStream.appId?.trim();
  const configuredUrl = configuredStream.url?.trim();
  const configuredVisualIdentifiers = [
    configuredId,
    configuredLabel,
    configuredAlias,
    configuredAppId,
  ]
    .map(value => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean);
  const configuredTerminalIdentifiers = [
    configuredId,
    configuredLabel,
    configuredAlias,
    configuredStream.ptyId,
    configuredStream.sourceProcessId,
    configuredStream.processId,
    configuredStream.startScriptId,
  ]
    .map(value => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean);
  return liveStreams.some(stream => {
    const streamRecord = stream as LiveStream & {
      url?: unknown;
      tabUrl?: unknown;
      windowId?: unknown;
      terminalSessionId?: unknown;
      processId?: unknown;
      ptyId?: unknown;
      sourceProcessId?: unknown;
    };
    if (isVisualConfiguredStream && isTerminalLikeLiveStream(stream)) {
      return false;
    }
    if (configuredKind === 'browser') {
      if (!isBrowserLikeLiveStream(stream)) {
        return false;
      }
    }
    if (configuredKind === 'app') {
      const streamAppId =
        typeof stream.appId === 'string' && stream.appId.trim().length > 0
          ? stream.appId.trim()
          : '';
      if (configuredAppId && streamAppId && streamAppId !== configuredAppId) {
        return false;
      }
      if (!isAppLikeLiveStream(stream)) {
        return false;
      }
    }
    const streamIdentifiers = [
      stream.streamId,
      stream.displayName,
      stream.alias,
      stream.appId,
      stream.appName,
      stream.windowName,
      stream.tabName,
      streamRecord.windowId,
      streamRecord.terminalSessionId,
      streamRecord.processId,
      streamRecord.ptyId,
      streamRecord.sourceProcessId,
    ]
      .map(value => (typeof value === 'string' ? value.trim() : ''))
      .filter(Boolean);
    const matchingConfiguredIdentifiers = isVisualConfiguredStream
      ? configuredVisualIdentifiers
      : configuredTerminalIdentifiers;
    if (matchingConfiguredIdentifiers.some(identifier => streamIdentifiers.includes(identifier))) {
      return true;
    }
    if (configuredAppId && stream.appId === configuredAppId) {
      return true;
    }
    const streamUrl = typeof streamRecord.url === 'string' ? streamRecord.url.trim() : '';
    const streamTabUrl = typeof streamRecord.tabUrl === 'string' ? streamRecord.tabUrl.trim() : '';
    if (
      configuredUrl &&
      ((streamUrl && urlsMatchForWorkspaceStream(streamUrl, configuredUrl)) ||
        (streamTabUrl && urlsMatchForWorkspaceStream(streamTabUrl, configuredUrl)))
    ) {
      return true;
    }
    return false;
  });
};

const liveStreamHasVisualFrame = (stream: LiveStream): boolean =>
  Array.isArray(stream.frames) &&
  stream.frames.some(frame => frame?.type === 'visual' && frame.path);

const configuredStreamHasActiveLiveMatch = (
  configuredStream: WorkspaceConfiguredStream,
  liveStreams: LiveStream[]
): boolean => {
  const configuredKind = getConfiguredStreamKind(configuredStream);
  return liveStreams.some(stream => {
    if (!configuredStreamHasLiveMatch(configuredStream, [stream])) {
      return false;
    }
    if (configuredKind === 'browser' || configuredKind === 'app') {
      return liveStreamHasVisualFrame(stream);
    }
    return true;
  });
};

const getConfiguredStreamPlaceholderId = (stream: WorkspaceConfiguredStream): string =>
  stream.ptyId ||
  stream.sourceProcessId ||
  stream.processId ||
  stream.startScriptId ||
  stream.alias ||
  stream.appId ||
  stream.id;

const getConfiguredStreamStartKey = (stream: WorkspaceConfiguredStream): string =>
  stream.processId || stream.sourceProcessId || stream.ptyId || stream.startScriptId || stream.id;

const getConfiguredStreamAlias = (stream: WorkspaceConfiguredStream): string =>
  stream.alias?.trim() || stream.id;

const getConfiguredStreamType = (stream: WorkspaceConfiguredStream): LiveStream['type'] => {
  const type = getConfiguredStreamKind(stream);
  if (type === 'desktop' || type === 'browser' || type === 'app') {
    return type;
  }
  if (type === 'terminal' || type === 'terminal-log') {
    return 'terminal';
  }
  return 'app';
};

const mergeConfiguredStreamMetadata = (
  liveStream: LiveStream,
  configuredStream: WorkspaceConfiguredStream,
  sessionId: string,
  employeeId?: string | null
): LiveStream => {
  const label = getConfiguredStreamLabel(configuredStream);
  const alias = getConfiguredStreamAlias(configuredStream);
  const url = getConfiguredStreamUrl(configuredStream);
  const configuredKind = getConfiguredStreamKind(configuredStream);
  const existingRecord = liveStream as LiveStream & { url?: unknown; tabUrl?: unknown };
  return {
    ...liveStream,
    displayName: label,
    alias,
    appName:
      configuredKind === 'desktop' || configuredKind === 'browser' || configuredKind === 'app'
        ? label
        : liveStream.appName,
    windowName:
      configuredKind === 'desktop' || configuredKind === 'browser' || configuredKind === 'app'
        ? label
        : liveStream.windowName,
    ...(configuredKind === 'browser' ? { tabName: label } : {}),
    ...(url ? { url, tabUrl: url } : {}),
    sessionId,
    employeeId: employeeId || liveStream.employeeId,
    updatedAt: liveStream.updatedAt ?? Date.now(),
    frames: liveStream.frames ?? [],
    annotations: liveStream.annotations ?? [],
    ...(existingRecord.url && !url ? { url: existingRecord.url as string } : {}),
    ...(existingRecord.tabUrl && !url ? { tabUrl: existingRecord.tabUrl as string } : {}),
  } as LiveStream;
};

const buildConfiguredStreamPlaceholder = (
  configuredStream: WorkspaceConfiguredStream,
  sessionId: string,
  employeeId: string,
  overrides: Partial<LiveStream> = {}
): LiveStream => {
  const now = Date.now();
  const label = getConfiguredStreamLabel(configuredStream);
  const streamId = overrides.streamId || getConfiguredStreamPlaceholderId(configuredStream);
  const url = getConfiguredStreamUrl(configuredStream);
  const type = getConfiguredStreamType(configuredStream);
  const configuredKind = getConfiguredStreamKind(configuredStream);
  return {
    streamId,
    displayName: label,
    alias: getConfiguredStreamAlias(configuredStream),
    appId:
      overrides.appId ||
      (configuredKind === 'desktop'
        ? WELL_KNOWN_APP_IDS.DESKTOP
        : configuredKind === 'terminal' || configuredKind === 'terminal-log'
          ? WELL_KNOWN_APP_IDS.TERMINAL
          : configuredStream.appId || (configuredKind === 'browser' ? 'browser' : 'app')),
    appName: overrides.appName || label,
    appIcon: overrides.appIcon ?? null,
    windowId: overrides.windowId || streamId,
    windowName: overrides.windowName || label,
    ...(overrides.tabId ? { tabId: overrides.tabId } : {}),
    ...(configuredKind === 'browser' ? { tabName: overrides.tabName || label } : {}),
    ...(url ? { url, tabUrl: url } : {}),
    sessionId,
    employeeId,
    timestamp: overrides.timestamp ?? now,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
    status: overrides.status || 'running',
    type,
    frames: overrides.frames ?? [],
    annotations: overrides.annotations ?? [],
    ...overrides,
  } as LiveStream;
};

const isTerminalCommandBlockedError = (value: unknown): boolean => {
  const message =
    value instanceof Error
      ? value.message
      : typeof value === 'string'
        ? value
        : String(value ?? '');
  return (
    /Terminal Command Blocked/i.test(message) || /previous command is still running/i.test(message)
  );
};

const terminalOutputSuggestsCommandIsRunning = (output: unknown, command: string): boolean => {
  if (typeof output !== 'string' || output.trim().length === 0 || command.trim().length === 0) {
    return false;
  }
  const normalizedOutput = output.replace(/\s+/g, ' ');
  const normalizedCommand = command.trim().replace(/\s+/g, ' ');
  return normalizedOutput.includes(normalizedCommand);
};

const terminalPayloadIndicatesProcessRunning = (payload: Record<string, unknown>): boolean =>
  payload.isProcessRunning === true || payload.processStatus === 'running';

const scoreConfiguredLiveStreamMatch = (
  configuredStream: WorkspaceConfiguredStream,
  liveStream: LiveStream
): number => {
  let score = 0;
  if (liveStream.status === 'running') {
    score += 100;
  }
  if (Array.isArray(liveStream.frames) && liveStream.frames.length > 0) {
    score += 1000;
  }
  if (liveStream.streamId !== getConfiguredStreamPlaceholderId(configuredStream)) {
    score += 25;
  }
  return score;
};

const getBestConfiguredLiveStreamMatch = (
  configuredStream: WorkspaceConfiguredStream,
  liveStreams: LiveStream[]
): LiveStream | null => {
  let bestMatch: LiveStream | null = null;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const liveStream of liveStreams) {
    if (!configuredStreamHasLiveMatch(configuredStream, [liveStream])) {
      continue;
    }
    const score = scoreConfiguredLiveStreamMatch(configuredStream, liveStream);
    if (!bestMatch || score > bestScore) {
      bestMatch = liveStream;
      bestScore = score;
    }
  }
  return bestMatch;
};

const shouldAutostartConfiguredStream = (stream: WorkspaceConfiguredStream): boolean => {
  if (stream.runPolicy === 'manual') {
    return false;
  }
  return getConfiguredStreamKind(stream) === 'desktop';
};

const isVisualConfiguredStream = (stream: WorkspaceConfiguredStream): boolean =>
  getConfiguredStreamKind(stream) === 'desktop' ||
  getConfiguredStreamKind(stream) === 'browser' ||
  getConfiguredStreamKind(stream) === 'app';

const isSuppressedNewChatConfiguredStream = (stream: WorkspaceConfiguredStream): boolean => {
  const identifiers = [stream.id, stream.alias, stream.displayName, stream.appId]
    .map(value => (typeof value === 'string' ? value.trim().toLowerCase() : ''))
    .filter(Boolean);
  return identifiers.some(
    identifier =>
      identifier.includes('mobile-dev') ||
      identifier.includes('mobile-simulator') ||
      identifier.includes('ios-simulator') ||
      identifier.includes('simulator') ||
      identifier.includes('logs') ||
      identifier.endsWith('-log')
  );
};

const isTerminalLiveStream = (stream: LiveStream): boolean => {
  return isTerminalLikeLiveStream(stream);
};

const isVisualLiveStream = (stream: LiveStream): boolean => {
  if (isTerminalLiveStream(stream)) {
    return false;
  }
  return isDesktopLiveStream(stream) || stream.type === 'browser' || stream.type === 'app';
};

const shouldHideLiveStreamFromNewChatStage = (
  stream: LiveStream,
  hiddenConfiguredStreams: WorkspaceConfiguredStream[]
): boolean =>
  hiddenConfiguredStreams.some(configuredStream =>
    configuredStreamHasLiveMatch(configuredStream, [stream])
  );

const getMaxAutostartWorkspaceVisualStreams = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.floor(value);
};

const getConfiguredStreamAutostartPriority = (stream: WorkspaceConfiguredStream): number => {
  const streamKind = getConfiguredStreamKind(stream);
  if (streamKind === 'browser') {
    return 0;
  }
  if (streamKind === 'app') {
    return 1;
  }
  if (streamKind === 'desktop') {
    return 2;
  }
  if (streamKind === 'terminal' || streamKind === 'terminal-log') {
    return 3;
  }
  return 3;
};

const getConfiguredStreamAutostartDelayMs = (
  stream: WorkspaceConfiguredStream,
  index: number
): number => {
  if (typeof stream.autostartDelayMs === 'number' && Number.isFinite(stream.autostartDelayMs)) {
    return Math.max(0, stream.autostartDelayMs);
  }
  const streamKind = getConfiguredStreamKind(stream);
  if (streamKind === 'browser') {
    return index === 0 ? 1000 : 3000;
  }
  if (streamKind === 'app') {
    return 8000;
  }
  if (streamKind === 'terminal' || streamKind === 'terminal-log') {
    return 10000 + index * 2000;
  }
  return 0;
};

const waitForConfiguredStreamAutostart = (delayMs: number): Promise<void> =>
  new Promise(resolve => {
    window.setTimeout(resolve, delayMs);
  });

const upsertLiveStreamMetadata = async ({
  sessionId,
  employeeId,
  streamId,
  displayName,
  alias,
  appId,
  appName,
  windowId,
  windowName,
  streamType,
  tabId,
  tabName,
  url,
  reason,
}: {
  sessionId: string;
  employeeId: string;
  streamId: string;
  displayName: string;
  alias?: string | null;
  appId: string;
  appName: string;
  windowId: string;
  windowName: string;
  streamType: string;
  tabId?: string | null;
  tabName?: string | null;
  url?: string | null;
  reason: string;
}): Promise<void> => {
  // Native mobile streams are owned by its bridge, not the desktop tool registry.
  if (isMobileNativeRuntimeView()) return;
  try {
    await p1_livestreamTools.livestream(
      {
        action: 'upsert',
        stream_id: streamId,
        display_name: displayName,
        ...(alias ? { alias } : {}),
        app_id: appId,
        app_name: appName,
        window_id: windowId,
        window_name: windowName,
        stream_type: streamType,
        status: 'running',
        ...(tabId ? { tabId } : {}),
        ...(tabName ? { tabName } : {}),
        ...(url ? { url, tabUrl: url } : {}),
      },
      reason,
      {
        employeeId,
        sessionId,
        source: 'user',
        userHidden: true,
        userInitiated: true,
      }
    );
  } catch (error) {
    console.warn('[NewChatPage] Failed to persist live stream metadata:', error);
  }
};

type DesktopStreamStartResult = {
  sessionId: string;
  streamId: string;
};

type DesktopDisplayBounds = { x?: number; y?: number; width: number; height: number };

const normalizeDesktopDisplayBounds = (value: unknown): DesktopDisplayBounds | undefined => {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const width =
    typeof record.width === 'number' && Number.isFinite(record.width) ? record.width : 0;
  const height =
    typeof record.height === 'number' && Number.isFinite(record.height) ? record.height : 0;
  if (width <= 0 || height <= 0) {
    return undefined;
  }
  return {
    ...(typeof record.x === 'number' && Number.isFinite(record.x) ? { x: record.x } : {}),
    ...(typeof record.y === 'number' && Number.isFinite(record.y) ? { y: record.y } : {}),
    width,
    height,
  };
};

const useCompactStreamViewport = (): boolean => {
  const [isCompact, setIsCompact] = React.useState(() =>
    typeof window === 'undefined'
      ? false
      : detectMobileEmbed() || isCompactStreamWindow(window.innerWidth)
  );

  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const update = () => {
      // Unfolding a phone must keep the mobile chat and desktop-only controls.
      setIsCompact(detectMobileEmbed() || isCompactStreamWindow(window.innerWidth));
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('aglitMobileBridgeReady', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('aglitMobileBridgeReady', update);
    };
  }, []);

  return isCompact;
};

type NewChatFocusedStreamStageProps = {
  avatarMonitorActive?: boolean;
  connectionPending?: boolean;
  primaryStream: LiveStream | null;
  streamControlSessionId: string | null;
  employeeId?: string | null;
  primaryConfiguredStream: WorkspaceConfiguredStream | null;
  primaryLaunchState?: 'starting' | 'error' | null;
  primaryLaunchMessage?: string | null;
  chatOpen: boolean;
  attachmentSessionId: string | null;
  attachmentStorageKey?: string;
  fullscreenLiveStreamId: string | null;
  deviceId?: string | null;
  employeeName?: string | null;
  failureSessionId?: string | null;
  allStreams: LiveStream[];
  onToggleFullscreen: (streamId: string) => void;
  onClose: () => void;
  onOpenStream: (targetSessionId: string, streamId: string) => void;
  onOpenComputer: () => void;
  onRetry: () => void;
  isDemoComputer?: boolean;
  onAskMillyAboutHiring?: () => void;
};

const NewChatFocusedStreamStage = React.memo(function NewChatFocusedStreamStage({
  avatarMonitorActive = false,
  connectionPending = false,
  primaryStream,
  streamControlSessionId,
  employeeId,
  primaryConfiguredStream,
  primaryLaunchState,
  primaryLaunchMessage,
  chatOpen,
  attachmentSessionId,
  attachmentStorageKey,
  fullscreenLiveStreamId,
  deviceId,
  employeeName,
  failureSessionId,
  allStreams,
  onToggleFullscreen,
  onClose,
  onOpenStream,
  onOpenComputer,
  onRetry,
  isDemoComputer = false,
  onAskMillyAboutHiring,
}: NewChatFocusedStreamStageProps) {
  const normalizedStreamControlSessionId =
    typeof streamControlSessionId === 'string' && streamControlSessionId.trim().length > 0
      ? streamControlSessionId.trim()
      : null;
  const normalizedViewerEmployeeId =
    typeof employeeId === 'string' && employeeId.trim().length > 0 ? employeeId.trim() : null;
  const interactivePrimaryStream = React.useMemo(() => {
    if (!primaryStream) {
      return null;
    }
    const needsSessionOverride = Boolean(
      normalizedStreamControlSessionId &&
      primaryStream.sessionId !== normalizedStreamControlSessionId
    );
    const needsAgentOverride = Boolean(
      normalizedViewerEmployeeId &&
      !(typeof primaryStream.employeeId === 'string' && primaryStream.employeeId.trim().length > 0)
    );
    if (!needsSessionOverride && !needsAgentOverride) {
      return primaryStream;
    }
    return {
      ...primaryStream,
      ...(needsSessionOverride ? { sessionId: normalizedStreamControlSessionId! } : {}),
      ...(needsAgentOverride ? { employeeId: normalizedViewerEmployeeId! } : {}),
    };
  }, [normalizedStreamControlSessionId, normalizedViewerEmployeeId, primaryStream]);
  const hasPrimarySurface = Boolean(primaryStream || primaryConfiguredStream);
  React.useEffect(() => {
    debugNewChatStreams('focused-stage-render', {
      hasPrimarySurface,
      rendersStream: Boolean(primaryStream),
      rendersPlaceholder: Boolean(!primaryStream && primaryConfiguredStream),
      primaryStream: summarizeNewChatStreamForDebug(primaryStream),
      primaryConfiguredStreamId: primaryConfiguredStream?.id ?? null,
      primaryConfiguredStreamLabel: primaryConfiguredStream
        ? getConfiguredStreamLabel(primaryConfiguredStream)
        : null,
      primaryLaunchState: primaryLaunchState ?? null,
      primaryLaunchMessage: primaryLaunchMessage ?? null,
      chatOpen,
      attachmentSessionId,
      fullscreenLiveStreamId,
      deviceId: deviceId ?? null,
      allStreams: allStreams.map(summarizeNewChatStreamForDebug),
    });
  }, [
    allStreams,
    attachmentSessionId,
    chatOpen,
    deviceId,
    fullscreenLiveStreamId,
    hasPrimarySurface,
    primaryConfiguredStream,
    primaryLaunchMessage,
    primaryLaunchState,
    primaryStream,
  ]);
  if (!hasPrimarySurface) {
    return null;
  }
  const primaryLabel = primaryConfiguredStream
    ? getConfiguredStreamLabel(primaryConfiguredStream)
    : 'Desktop';
  const isFailure = primaryLaunchState === 'error';
  const primaryStateText = isFailure ? 'Connection failed' : 'Connecting...';
  const resolvedFailureMessage =
    primaryLaunchMessage?.trim() || 'Unable to reach the selected desktop device.';
  const failureContext = [
    { label: 'Device', value: deviceId?.trim() },
    { label: 'Session', value: failureSessionId?.trim() },
  ].filter((entry): entry is { label: string; value: string } => Boolean(entry.value));
  return (
    <div className="aglit-new-chat-stream-focused-layout">
      {interactivePrimaryStream ? (
        <div className="aglit-new-chat-stream-primary">
          <LiveStreamWindow
            event={interactivePrimaryStream}
            attachmentSessionId={attachmentSessionId ?? undefined}
            attachmentStorageKey={attachmentStorageKey}
            signalingSessionId={normalizedStreamControlSessionId ?? undefined}
            deferWebRtc={connectionPending || !normalizedStreamControlSessionId}
            variant="full"
            showControls={!connectionPending && !avatarMonitorActive}
            showFooter={!avatarMonitorActive}
            showDeviceSelector={!avatarMonitorActive}
            lockStreamTarget={avatarMonitorActive}
            borderless={true}
            interactionBlocked={connectionPending}
            suppressInteractionBlockedNotice={false}
            onToggleFullscreen={() => {
              onToggleFullscreen(interactivePrimaryStream.streamId);
            }}
            isFullscreenOverride={!avatarMonitorActive && fullscreenLiveStreamId === interactivePrimaryStream.streamId}
            fullBleed={true}
            suppressInternalLandscapeRotation={
              fullscreenLiveStreamId !== interactivePrimaryStream.streamId
            }
            showDesktopActionControls={!avatarMonitorActive && fullscreenLiveStreamId === interactivePrimaryStream.streamId}
            showAppPickerControl={false}
            deviceId={deviceId}
            employeeName={employeeName}
            onRetryConnection={onRetry}
            className="h-full overflow-hidden border-0 bg-transparent shadow-none"
            onClose={onClose}
            onOpenStream={onOpenStream}
            availableVisualStreams={allStreams}
            onOpenComputer={onOpenComputer}
            isDemoComputer={isDemoComputer}
            onAskMillyAboutHiring={onAskMillyAboutHiring}
          />
        </div>
      ) : primaryConfiguredStream ? (
        <div className="aglit-new-chat-stream-primary aglit-new-chat-stream-primary-placeholder">
          <div
            className={`aglit-new-chat-primary-loading-card ${isFailure ? 'is-error' : ''}`}
            role={isFailure ? 'alert' : 'status'}
            aria-live={isFailure ? 'assertive' : 'polite'}
          >
            <span className="aglit-new-chat-primary-loading-icon" aria-hidden="true">
              {isFailure ? (
                <AlertTriangle size={18} strokeWidth={2} />
              ) : (
                <Loader2 size={18} strokeWidth={2} />
              )}
            </span>
            <span className="aglit-new-chat-primary-loading-copy">
              <span className="aglit-new-chat-primary-loading-title">{primaryLabel}</span>
              <span className="aglit-new-chat-primary-loading-state">{primaryStateText}</span>
              {isFailure ? (
                <>
                  <span className="aglit-new-chat-primary-loading-message">
                    {resolvedFailureMessage}
                  </span>
                  <span className="aglit-new-chat-primary-loading-recovery">
                    Automatic recovery will retry the secure stream in the background. Confirm the
                    device is online, or retry now.
                  </span>
                  {failureContext.length > 0 ? (
                    <span
                      className="aglit-new-chat-primary-loading-context"
                      aria-label="Failed stream context"
                    >
                      {failureContext.map(entry => (
                        <span
                          className="aglit-new-chat-primary-loading-context-row"
                          key={entry.label}
                        >
                          <span>{entry.label}</span>
                          <code title={entry.value}>{entry.value}</code>
                        </span>
                      ))}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="aglit-new-chat-primary-loading-retry"
                    onClick={onRetry}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    Retry now
                  </button>
                </>
              ) : null}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}, areEqualNewChatFocusedStreamStageProps);

function areEqualNewChatFocusedStreamStageProps(
  previous: NewChatFocusedStreamStageProps,
  next: NewChatFocusedStreamStageProps
): boolean {
  return (
    previous.avatarMonitorActive === next.avatarMonitorActive &&
    previous.primaryStream === next.primaryStream &&
    previous.primaryConfiguredStream === next.primaryConfiguredStream &&
    previous.primaryLaunchState === next.primaryLaunchState &&
    previous.primaryLaunchMessage === next.primaryLaunchMessage &&
    previous.chatOpen === next.chatOpen &&
    previous.attachmentSessionId === next.attachmentSessionId &&
    previous.attachmentStorageKey === next.attachmentStorageKey &&
    previous.connectionPending === next.connectionPending &&
    previous.fullscreenLiveStreamId === next.fullscreenLiveStreamId &&
    previous.deviceId === next.deviceId &&
    previous.employeeName === next.employeeName &&
    previous.streamControlSessionId === next.streamControlSessionId &&
    previous.failureSessionId === next.failureSessionId &&
    previous.allStreams === next.allStreams &&
    previous.onToggleFullscreen === next.onToggleFullscreen &&
    previous.onClose === next.onClose &&
    previous.onOpenStream === next.onOpenStream &&
    previous.onOpenComputer === next.onOpenComputer &&
    previous.onRetry === next.onRetry &&
    previous.isDemoComputer === next.isDemoComputer &&
    previous.onAskMillyAboutHiring === next.onAskMillyAboutHiring
  );
}

type DesktopBrowserShortcutKey = {
  passthroughKey: 'fn' | 'Win';
};

const resolveDesktopBrowserShortcutKey = (): DesktopBrowserShortcutKey | null => {
  if (typeof navigator === 'undefined') {
    return null;
  }
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platformSource = [nav.userAgentData?.platform, nav.platform, nav.userAgent]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' ')
    .toLowerCase();
  if (platformSource.includes('mac')) {
    return {
      passthroughKey: 'fn',
    };
  }
  if (platformSource.includes('win')) {
    return {
      passthroughKey: 'Win',
    };
  }
  return null;
};

const NEW_CHAT_PANEL_DEFAULT_WIDTH_PX = 380;
const NEW_CHAT_PANEL_MIN_WIDTH_PX = 320;
const NEW_CHAT_PANEL_MAX_WIDTH_PX = 720;

const toEmailLocalPart = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .replace(/\.+/g, '.');

const getTaskSequenceEmployeeId = (task: UITask): string | null => {
  const sequenceTool = task.sequence?.tool;
  const employeeId = sequenceTool?.config?.employeeId;
  return typeof employeeId === 'string' && employeeId.trim().length > 0 ? employeeId.trim() : null;
};

const getTaskAssociatedEmployeeId = (task: UITask): string | null => {
  return getTaskSequenceEmployeeId(task);
};

const toBaseEmployeeId = (employeeId: string): string => {
  const trimmed = employeeId.trim();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return trimmed;
  }
  return trimmed.slice(0, atIndex);
};

const matchesTaskEmployeeId = (selectedEmployeeId: string, taskEmployeeId: string): boolean => {
  const normalizedSelectedEmployeeId = selectedEmployeeId.trim();
  const normalizedTaskEmployeeId = taskEmployeeId.trim();
  if (!normalizedSelectedEmployeeId || !normalizedTaskEmployeeId) {
    return false;
  }
  if (normalizedSelectedEmployeeId === normalizedTaskEmployeeId) {
    return true;
  }
  return toBaseEmployeeId(normalizedSelectedEmployeeId) === toBaseEmployeeId(normalizedTaskEmployeeId);
};

const collectEmailTriggerMailboxes = (
  task: UITask,
  selectedEmployeeId: string,
  selectedAgentName: string
): string[] => {
  if (task.systemTaskKey === 'default-email-router') {
    return [];
  }
  const taskEmployeeId = getTaskAssociatedEmployeeId(task);
  if (taskEmployeeId && !matchesTaskEmployeeId(selectedEmployeeId, taskEmployeeId)) {
    return [];
  }
  const triggers = Array.isArray(task.trigger) ? task.trigger : [];
  const agentLocalPart = toEmailLocalPart(selectedAgentName);
  return triggers
    .flatMap(trigger => {
      if (!trigger || typeof trigger !== 'object' || trigger.type !== 'email') {
        return [];
      }
      const mailbox =
        typeof trigger.mailbox === 'string' && trigger.mailbox.trim().length > 0
          ? trigger.mailbox.trim()
          : null;
      const fallbackTo =
        typeof trigger.to === 'string' && trigger.to.trim().length > 0 ? trigger.to.trim() : null;
      return mailbox ? [mailbox] : fallbackTo ? [fallbackTo] : [];
    })
    .filter(Boolean)
    .sort((left, right) => {
      const leftMatchesAgent = left.toLowerCase().startsWith(`${agentLocalPart}@`);
      const rightMatchesAgent = right.toLowerCase().startsWith(`${agentLocalPart}@`);
      return Number(rightMatchesAgent) - Number(leftMatchesAgent);
    });
};

type WorkspaceAssistantOption = {
  id: string;
  name?: string;
  shortDescription?: string;
  description?: string;
  examplePhrases?: ExamplePhraseWithTags[];
};

const toWorkspaceAssistantExamplePhrases = (phrases: unknown): ExamplePhraseWithTags[] =>
  normalizeExamplePhraseList(
    (() => {
      if (!Array.isArray(phrases)) {
        return [];
      }
      const normalized: ExamplePhraseWithTags[] = [];
      for (const entry of phrases) {
        if (typeof entry === 'string') {
          const phrase = entry.trim();
          if (phrase) {
            normalized.push({ phrase });
          }
          continue;
        }
        if (
          entry &&
          typeof entry === 'object' &&
          'phrase' in entry &&
          typeof (entry as { phrase?: unknown }).phrase === 'string'
        ) {
          const phrase = (entry as { phrase: string }).phrase.trim();
          if (!phrase) {
            continue;
          }
          const tags = Array.isArray((entry as { tags?: unknown }).tags)
            ? ((entry as { tags?: unknown }).tags as unknown[]).filter(
                (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0
              )
            : undefined;
          normalized.push({
            phrase,
            ...(tags && tags.length > 0 ? { tags } : {}),
          });
        }
      }
      return normalized;
    })()
  );

const matchesPrimaryAssistantEmployeeId = (
  expectedEmployeeId: string,
  agent: Pick<WorkspaceAssistantOption, 'id'>
): boolean => {
  const normalizedExpected = normalizePrimaryAssistantEmployeeId(expectedEmployeeId)?.toLowerCase();
  if (!normalizedExpected) {
    return false;
  }

  const normalizedEmployeeId = normalizePrimaryAssistantEmployeeId(agent.id)?.toLowerCase();
  return normalizedEmployeeId === normalizedExpected;
};

const isSystemAgent = (agent: { id?: string; categories?: string[] | null | undefined }): boolean =>
  agent.id === ROOT_EMPLOYEE_ID ||
  agent.id === MYRA_PERSONALIZATION_EMPLOYEE_ID ||
  (agent.categories ?? []).some(category => category === 'System');

const isDefaultWorkspaceOnlyAgent = (
  agent: { id?: string; name?: string | null | undefined },
  isReferenceWorkspace: boolean
): boolean => {
  if (!isReferenceWorkspace) {
    return false;
  }
  return agent.id === ROOT_EMPLOYEE_ID;
};

const stripTrailingWorkspaceSuffix = (value: string | null | undefined): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  // Local identifies this computer; it is part of the employee's display name.
  if (/\(Local\)$/i.test(trimmed)) return trimmed;
  return trimmed.replace(/\s*\([^)]*\)\s*$/, '').trim();
};

const normalizeSessionEmployeeId = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const truncatePhrase = (phrase: string, maxChars: number): string => {
  const normalized = phrase.trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
};

const buildTryPhraseLabel = (
  prefix: 'Try asking' | 'Try saying',
  phrase: string,
  maxPhraseChars: number
): string => `${prefix} "${truncatePhrase(phrase, maxPhraseChars).replace(/"/g, "'")}"`;

const EXAMPLE_PHRASE_ROTATION_INTERVAL_MS = 9000;
const MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS = 72;
const toErrorLog = (error: unknown): Record<string, unknown> => {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }
  return {
    value: error,
  };
};

const DEV_NEW_CHAT_DEBUG_MAX_CHARS = 12_000;

const buildDevNewChatDebugPayload = (payload: unknown): string => {
  try {
    const serialized = JSON.stringify(payload, (_key, value) => {
      if (typeof value === 'string' && value.length > 800) {
        return `${value.slice(0, 800)}...[truncated ${value.length - 800} chars]`;
      }
      if (Array.isArray(value) && value.length > 40) {
        return [...value.slice(0, 40), `...[truncated ${value.length - 40} items]`];
      }
      return value;
    });
    return serialized.length > DEV_NEW_CHAT_DEBUG_MAX_CHARS
      ? `${serialized.slice(0, DEV_NEW_CHAT_DEBUG_MAX_CHARS)}...[truncated ${serialized.length - DEV_NEW_CHAT_DEBUG_MAX_CHARS} chars]`
      : serialized;
  } catch (error) {
    return JSON.stringify({
      serializationError: error instanceof Error ? error.message : String(error),
    });
  }
};

export const NewChatPage = React.memo(function NewChatPage() {
  const { visible: vmDisplayVisible, setVisible: setVmDisplayVisible } = React.useContext(VmDisplayVisibilityContext);
  const [deviceSelectorHost, setDeviceSelectorHost] = React.useState<HTMLDivElement | null>(null);
  React.useEffect(() => {
    if (new URLSearchParams(window.location.search).get('desktopFullscreen') === '1') setVmDisplayVisible?.(true);
  }, [setVmDisplayVisible]);
  // Keep the header anchored even while connection/loading replaces the composer.
  useMobileChatViewport();
  const isDocumentVisible = useDocumentVisibility();
  const isChatPageActive = usePageStore(state =>
    ['new-chat', 'home', 'chat'].includes(state.currentView)
  );
  const canStartWorkspaceStreams = isDocumentVisible && isChatPageActive;
  const [desktopBrowserShortcutKey, setDesktopBrowserShortcutKey] =
    React.useState<DesktopBrowserShortcutKey | null>(null);
  const remoteHeaderDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const remoteHeaderSelectedDeviceId = useRemoteBootstrapStore(
    state => state.remoteHeaderSelectedDeviceId
  );
  const remoteRuntimeAuthReady = useRemoteBootstrapStore(state => state.remoteRuntimeAuthReady);
  const remoteBootstrapError = useRemoteBootstrapStore(state => state.error);
  const onRefreshRemoteHeaderDevices = useRemoteBootstrapStore(
    state => state.onRefreshRemoteHeaderDevices
  );
  const onRetryRemoteBootstrap = useRemoteBootstrapStore(state => state.onRetry);
  const onSelectRemoteHeaderDevice = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderDevice
  );
  const onDeleteRemoteHeaderDevice = useRemoteBootstrapStore(
    state => state.onDeleteRemoteHeaderDevice
  );
  const writeDevNewChatDebug = React.useCallback((payload: unknown) => {
    if (typeof window === 'undefined') {
      return;
    }
    const hostname = window.location.hostname || '';
    if (
      hostname !== 'localhost' &&
      hostname !== '127.0.0.1' &&
      !hostname.endsWith('.localhost') &&
      hostname !== 'aglit.test' &&
      !hostname.endsWith('.aglit.test') &&
      hostname !== 'aglit.app' &&
      !hostname.endsWith('.aglit.app')
    ) {
      return;
    }
    try {
      const debugNodeId = 'aglit-new-chat-debug';
      const serialized = buildDevNewChatDebugPayload({
        at: new Date().toISOString(),
        payload,
      });
      const existingNode = document.getElementById(debugNodeId);
      if (existingNode) {
        existingNode.textContent = serialized;
      } else {
        const node = document.createElement('script');
        node.id = debugNodeId;
        node.type = 'application/json';
        node.textContent = serialized;
        document.head?.appendChild(node);
      }
    } catch {
      // best effort dev-only debug signal
    }
  }, []);

  const { error: showError } = useToast();

  React.useEffect(() => {
    setDesktopBrowserShortcutKey(
      isElectronDesktopContext() ? null : resolveDesktopBrowserShortcutKey()
    );
  }, []);

  const queuePendingRemoteNewChatLaunch = React.useCallback(
    async (input: {
      sessionId: string;
      employeeId: string;
      deviceId?: string | null;
      message: string;
      attachments?: SendMessageAttachmentInput[] | null;
    }) => {
      const trimmedMessage = input.message.trim();
      const attachments = input.attachments?.length ? input.attachments : undefined;
      if (!trimmedMessage && !attachments) {
        return;
      }

      const selectedDeviceId =
        input.deviceId?.trim() ||
        useRemoteRouteStore.getState().deviceId ||
        useRemoteScopeStore.getState().deviceId ||
        null;
      const accountScopeKey = useWebChatDockStore.getState().accountScopeKey;
      const existingLaunch = useRemoteNewChatLaunchStore.getState().peekLaunch(input.sessionId);
      if (existingLaunch?.dispatchState === 'dispatching' &&
        matchesRemoteNewChatLaunchScope(existingLaunch, {
          sessionId: input.sessionId,
          employeeId: input.employeeId,
          deviceId: selectedDeviceId,
          accountScopeKey,
        })) {
        return;
      }

      const clientMessageId = appendNewChatLaunchMessage(input);

      const rollbackTurn = beginOptimisticRemoteSessionTurn(input.sessionId, input.employeeId);

      const createdAt = Date.now();
      try {
        await dispatchRemoteNewChatLaunch(
          {
            sessionId: input.sessionId,
            employeeId: input.employeeId,
            deviceId: selectedDeviceId,
            accountScopeKey,
            message: trimmedMessage,
            attachments: attachments ?? null,
            clientMessageId,
            dispatchState: 'dispatching',
            createdAt,
          },
          () => runtimeAPI.sendMessage(trimmedMessage, input.employeeId, input.sessionId, {
            attachments: attachments ?? null,
            deviceId: selectedDeviceId,
            clientMessageId,
          })
        );
        markNewChatLaunchMessageSent(input, clientMessageId);
      } catch (error) {
        rollbackTurn();
        console.warn('[NewChatPage] New chat dispatch is awaiting retry', {
          sessionId: input.sessionId,
          clientMessageId,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
    []
  );
  const nativeAgent = React.useContext(NativeRuntimeAgentContext);
  const agents = useAgentStore(state => state.agents);
  const refreshAgents = useAgentStore(state => state.refreshAgents);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const isDemoComputer = useProviderSettingsStore(state => state.isDemoComputer);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteScopeAuthReady = useRemoteScopeStore(state => state.authReady);
  const submissionAuthEpoch = useRemoteScopeStore(state => state.cacheEpoch);
  const submissionAccount = useWebChatDockStore(state => state.accountScopeKey);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeView = useRemoteRouteStore(state => state.view);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeEmployeeId = useRemoteRouteStore(state => state.employeeId);
  const routeSessionInitEmployeeId = useRemoteRouteStore(state => state.sessionInitEmployeeId);
  const replaceRemoteRoute = useRemoteRouteStore(state => state.replaceRoute);
  const pushRemoteRoute = useRemoteRouteStore(state => state.pushRoute);
  const {
    references,
    refreshing: refreshingWorkspaces,
    refreshWorkspaces,
    selectedWorkspace,
    isResolvingRoutedWorkspace,
    forcedReferenceId,
    headerWorkspaces: remoteHeaderWorkspaces,
    selectedHeaderWorkspaceId: selectedRemoteHeaderWorkspaceId,
    isRemoteScopedPage,
    deviceId: taskRouteDeviceId,
    primaryEmployeeId: taskRouteEmployeeId,
  } = useRemoteWorkspaceSelection();
  const {
    workspaces: allHeaderWorkspaces,
    refreshWorkspaces: refreshAllHeaderWorkspaces,
    refreshing: refreshingAllHeaderWorkspaces,
  } = useWorkspace();
  const isDefaultSelectedWorkspace = isDefaultWorkspace(selectedWorkspace);
  const canonicalSelectedWorkspaceId = isDefaultSelectedWorkspace
    ? null
    : resolveWorkspaceCanonicalId(selectedWorkspace);
  const selectedWorkspaceTaskScopeId =
    canonicalSelectedWorkspaceId;
  const effectiveRemoteWorkspaceTaskScopeId = React.useMemo(
    () => selectedWorkspaceTaskScopeId, [selectedWorkspaceTaskScopeId]
  );
  const effectiveRemoteDeviceId = nativeAgent ? (isMobileNativeRuntimeView() ? mobileNativeRuntimeDeviceId() : `agent:${nativeAgent.id}`) : resolveSelectedRemoteDesktopDeviceId({
    headerDeviceId: remoteHeaderSelectedDeviceId,
    routeDeviceId,
    scopeDeviceId: remoteScopeDeviceId,
  });
  const referencesBySlug = React.useMemo(() => createReferencesBySlug(references), [references]);
  const computerBootstrapScopeId =
    isRemoteScopedPage && effectiveRemoteWorkspaceTaskScopeId
      ? effectiveRemoteWorkspaceTaskScopeId
      : isDefaultSelectedWorkspace
        ? null
        : canonicalSelectedWorkspaceId;
  const computerBootstrapResources = useComputerBootstrapResources(
    computerBootstrapScopeId
  );
  const [installedEmployee, setInstalledEmployee] = React.useState<{deviceId: string | null; id: string} | null>(null);
  const installedLocalEmployeeId = installedEmployee?.deviceId === (effectiveRemoteDeviceId ?? null)
    ? installedEmployee?.id ?? null : null;
  React.useEffect(() => {
    if (nativeAgent || (!isElectronDesktopContext() && !isRemoteScopedPage) ||
        (isRemoteScopedPage && !remoteScopeAuthReady)) return;
    let active = true;
    void runtimeAPI.listAgents().then(metadata => {
      const installedId = normalizeSessionEmployeeId(metadata.installedEmployeeId);
      if (active && metadata.success && installedId && installedId !== ROOT_EMPLOYEE_ID &&
          metadata.agents?.some(agent => agent.id === installedId)) {
        setInstalledEmployee({deviceId: effectiveRemoteDeviceId ?? null, id: installedId});
      }
    }).catch(error => console.warn('[NewChatPage] Failed to discover installed employee:', error));
    return () => { active = false; };
  }, [nativeAgent, effectiveRemoteDeviceId, isRemoteScopedPage, remoteScopeAuthReady]);
  const primaryAssistantId = React.useMemo(() => {
    if (nativeAgent) return nativeAgent.id;
    if (isRemoteScopedPage && installedLocalEmployeeId) return installedLocalEmployeeId;
    const normalizedPrimaryAssistantId = normalizePrimaryAssistantEmployeeId(
      selectedWorkspace.primaryAssistantEmployeeId
    );
    const resolvedRemotePrimaryAssistantId = normalizePrimaryAssistantEmployeeId(
      remoteResolvedContext?.resolvedEmployeeId
    );
    const resourcePrimaryAssistantId =
      isRemoteScopedPage && computerBootstrapResources.agents.length > 0
        ? normalizePrimaryAssistantEmployeeId(computerBootstrapResources.agents[0]?.id)
        : null;
    if (!isDefaultSelectedWorkspace) {
      // The authenticated runtime resolves the assistant for the selected device.
      // A workspace's first agent is its default, not the owner of every device.
      // Code resources still take precedence over stale stored workspace defaults.
      return (
        resolvedRemotePrimaryAssistantId ||
        resourcePrimaryAssistantId ||
        normalizedPrimaryAssistantId ||
        ROOT_EMPLOYEE_ID
      );
    }
    if (isRemoteScopedLocation()) {
      // Personal devices have an installed employee, independently of company
      // metadata. Never dispatch a template ID while native discovery loads.
      return [installedLocalEmployeeId, resolvedRemotePrimaryAssistantId,
        normalizedPrimaryAssistantId, resourcePrimaryAssistantId]
        .find(id => id && id !== ROOT_EMPLOYEE_ID) || '';
    }
    // The template ID is not a native employee identity. Wait for the runtime's
    // installed metadata rather than dispatching requests with a stale default.
    if (isElectronDesktopContext()) return installedLocalEmployeeId || '';
    return normalizedPrimaryAssistantId || ROOT_EMPLOYEE_ID;
  }, [
    installedLocalEmployeeId,
    nativeAgent,
    isDefaultSelectedWorkspace,
    isRemoteScopedPage,
    remoteResolvedContext?.resolvedEmployeeId,
    selectedWorkspace,
    computerBootstrapResources.agents,
  ]);
  const [remotePrimaryAssistant, setRemotePrimaryAssistant] = React.useState<ApiAgent | null>(null);
  const endpointAssistantId = resolvedRemoteAssistantId({
    authReady: remoteScopeAuthReady,
    deviceId: effectiveRemoteDeviceId,
    context: remoteResolvedContext,
  });
  const endpointRootAssistantReady = isRemoteScopedPage &&
    endpointAssistantId === ROOT_EMPLOYEE_ID && remotePrimaryAssistant?.id === ROOT_EMPLOYEE_ID;
  React.useEffect(() => {
    if (!isRemoteScopedLocation() || isDefaultSelectedWorkspace) {
      setRemotePrimaryAssistant(null);
      return;
    }
    let cancelled = false;
    setRemotePrimaryAssistant(null);
    if (endpointAssistantId !== primaryAssistantId) return;
    void runtimeAPI
      .getAgent(primaryAssistantId)
      .then(agent => {
        if (!cancelled) {
          setRemotePrimaryAssistant(agent);
        }
      })
      .catch(error => {
        if (!cancelled) {
          console.warn('[NewChatPage] Failed to load remote primary assistant metadata:', error);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [endpointAssistantId, isDefaultSelectedWorkspace, primaryAssistantId, selectedWorkspace.id]);
  const workspaceAgents = React.useMemo<WorkspaceAssistantOption[]>(() => {
    if (nativeAgent) return [{
      id: nativeAgent.id,
      name: nativeAgent.name,
      examplePhrases: toWorkspaceAssistantExamplePhrases(nativeAgent.examplePhrases),
      ...(nativeAgent.shortDescription ? {shortDescription: nativeAgent.shortDescription} : {}),
      ...(nativeAgent.description ? {description: nativeAgent.description} : {}),
    }];
    const shouldUseWorkspaceResourceAgents =
      !isDefaultSelectedWorkspace ||
      (isRemoteScopedPage &&
        computerBootstrapScopeId &&
        computerBootstrapResources.agents.length > 0);
    if (shouldUseWorkspaceResourceAgents) {
      const resourceAgents = computerBootstrapResources.agents.map(resource => {
        const isPrimaryAssistant = matchesPrimaryAssistantEmployeeId(primaryAssistantId, {
          id: resource.id,
        });
        const description = isPrimaryAssistant
          ? remoteResolvedContext?.resolvedAgentShortDescription?.trim() ||
            selectedWorkspace.primaryAssistantShortDescription?.trim() ||
            remotePrimaryAssistant?.shortDescription?.trim() ||
            remotePrimaryAssistant?.description?.trim() ||
            resource.description
          : resource.description;
        const examplePhrases = isPrimaryAssistant
          ? Array.isArray(remoteResolvedContext?.resolvedAgentExamplePhrases)
            ? remoteResolvedContext.resolvedAgentExamplePhrases
            : Array.isArray(selectedWorkspace.primaryAssistantExamplePhrases)
              ? selectedWorkspace.primaryAssistantExamplePhrases
              : remotePrimaryAssistant?.examplePhrases || resource.examplePhrases
          : resource.examplePhrases;
        return {
          id: resource.id,
          name:
            (isPrimaryAssistant ? remoteResolvedContext?.resolvedAgentName?.trim() : null) ||
            (isPrimaryAssistant ? selectedWorkspace.primaryAssistantName?.trim() : null) ||
            (isPrimaryAssistant ? remotePrimaryAssistant?.name?.trim() : null) ||
            resource.name,
          ...(description ? { shortDescription: description, description } : {}),
          ...(examplePhrases
            ? { examplePhrases: toWorkspaceAssistantExamplePhrases(examplePhrases) }
            : {}),
        };
      });
      if (
        remotePrimaryAssistant &&
        resourceAgents.length === 0 &&
        primaryAssistantId.trim().length > 0
      ) {
        const description =
          selectedWorkspace.primaryAssistantShortDescription?.trim() ||
          remotePrimaryAssistant.shortDescription?.trim() ||
          remotePrimaryAssistant.description?.trim();
        resourceAgents.push({
          id: primaryAssistantId,
          name:
            selectedWorkspace.primaryAssistantName?.trim() ||
            remotePrimaryAssistant.name?.trim() ||
            'Assistant',
          ...(description ? { shortDescription: description, description } : {}),
          ...((
            Array.isArray(selectedWorkspace.primaryAssistantExamplePhrases)
              ? selectedWorkspace.primaryAssistantExamplePhrases
              : remotePrimaryAssistant.examplePhrases
          )
            ? {
                examplePhrases: toWorkspaceAssistantExamplePhrases(
                  Array.isArray(selectedWorkspace.primaryAssistantExamplePhrases)
                    ? selectedWorkspace.primaryAssistantExamplePhrases
                    : remotePrimaryAssistant.examplePhrases
                ),
              }
            : {}),
        });
      }
      const hasPrimaryResourceAgent = resourceAgents.some(agent =>
        matchesPrimaryAssistantEmployeeId(primaryAssistantId, agent)
      );
      if (
        !hasPrimaryResourceAgent &&
        isRemoteScopedLocation() &&
        primaryAssistantId.trim().length > 0
      ) {
        const description =
          remoteResolvedContext?.resolvedAgentShortDescription?.trim() ||
          selectedWorkspace.primaryAssistantShortDescription?.trim() ||
          remotePrimaryAssistant?.shortDescription?.trim() ||
          remotePrimaryAssistant?.description?.trim();
        const examplePhrases = Array.isArray(remoteResolvedContext?.resolvedAgentExamplePhrases)
          ? remoteResolvedContext.resolvedAgentExamplePhrases
          : Array.isArray(selectedWorkspace.primaryAssistantExamplePhrases)
            ? selectedWorkspace.primaryAssistantExamplePhrases
            : remotePrimaryAssistant?.examplePhrases;
        resourceAgents.unshift({
          id: primaryAssistantId,
          name:
            remoteResolvedContext?.resolvedAgentName?.trim() ||
            selectedWorkspace.primaryAssistantName?.trim() ||
            remotePrimaryAssistant?.name?.trim() ||
            'Assistant',
          ...(description ? { shortDescription: description, description } : {}),
          ...(examplePhrases
            ? { examplePhrases: toWorkspaceAssistantExamplePhrases(examplePhrases) }
            : {}),
        });
      }
      const primaryAgent =
        resourceAgents.find(agent => matchesPrimaryAssistantEmployeeId(primaryAssistantId, agent)) ||
        null;
      const orderedAgents = primaryAgent
        ? [primaryAgent, ...resourceAgents.filter(agent => agent.id !== primaryAgent.id)]
        : resourceAgents;
      const seen = new Set<string>();
      return orderedAgents.filter(agent => {
        if (!agent.id || seen.has(agent.id) || isDefaultWorkspaceOnlyAgent(agent, true)) {
          return false;
        }
        seen.add(agent.id);
        return true;
      });
    }

    const scopedAgents = agents.filter(agent =>
      matchesWorkspaceAgent(agent, selectedWorkspace, {
        referencesBySlug,
      })
    );
    const sortedAgents = [...scopedAgents].sort((left, right) => {
      const leftSystemRank = isSystemAgent(left) ? 0 : 1;
      const rightSystemRank = isSystemAgent(right) ? 0 : 1;
      if (leftSystemRank !== rightSystemRank) {
        return leftSystemRank - rightSystemRank;
      }
      return (left.name || left.id).localeCompare(right.name || right.id);
    });
    const primaryAgent =
      sortedAgents.find(agent =>
        matchesPrimaryAssistantEmployeeId(primaryAssistantId, {
          id: agent.id,
        })
      ) ||
      agents.find(agent =>
        matchesPrimaryAssistantEmployeeId(primaryAssistantId, {
          id: agent.id,
        })
      ) ||
      null;
    const remotePrimaryAgent =
      !primaryAgent && isRemoteScopedLocation() && primaryAssistantId.trim().length > 0
        ? {
            id: primaryAssistantId,
            name:
              remoteResolvedContext?.resolvedAgentName?.trim() ||
              selectedWorkspace.primaryAssistantName?.trim() ||
              'Assistant',
            ...(remoteResolvedContext?.resolvedAgentShortDescription?.trim() ||
            selectedWorkspace.primaryAssistantShortDescription?.trim()
              ? {
                  shortDescription:
                    remoteResolvedContext?.resolvedAgentShortDescription?.trim() ||
                    selectedWorkspace.primaryAssistantShortDescription?.trim(),
                  description:
                    remoteResolvedContext?.resolvedAgentShortDescription?.trim() ||
                    selectedWorkspace.primaryAssistantShortDescription?.trim(),
                }
              : {}),
            ...(Array.isArray(remoteResolvedContext?.resolvedAgentExamplePhrases) ||
            Array.isArray(selectedWorkspace.primaryAssistantExamplePhrases)
              ? {
                  examplePhrases: toWorkspaceAssistantExamplePhrases(
                    Array.isArray(remoteResolvedContext?.resolvedAgentExamplePhrases)
                      ? remoteResolvedContext.resolvedAgentExamplePhrases
                      : selectedWorkspace.primaryAssistantExamplePhrases
                  ),
                }
              : {}),
          }
        : null;
    const orderedAgents = primaryAgent
      ? [primaryAgent, ...sortedAgents.filter(agent => agent.id !== primaryAgent.id)]
      : remotePrimaryAgent
        ? [remotePrimaryAgent, ...sortedAgents]
        : sortedAgents;
    const seen = new Set<string>();
    return orderedAgents.filter(agent => {
      if (
        !agent?.id ||
        seen.has(agent.id) ||
        isDefaultWorkspaceOnlyAgent(agent, !isDefaultSelectedWorkspace)
      ) {
        return false;
      }
      seen.add(agent.id);
      return true;
    });
  }, [
    nativeAgent,
    agents,
    primaryAssistantId,
    referencesBySlug,
    remotePrimaryAssistant,
    remoteResolvedContext?.resolvedAgentExamplePhrases,
    remoteResolvedContext?.resolvedAgentName,
    remoteResolvedContext?.resolvedAgentShortDescription,
    selectedWorkspace,
    isDefaultSelectedWorkspace,
    isRemoteScopedPage,
    computerBootstrapScopeId,
    computerBootstrapResources.agents,
  ]);
  const routeRequestedChatEmployeeId = React.useMemo(
    () => nativeAgent?.id ?? normalizeSessionEmployeeId(routeEmployeeId) ?? normalizeSessionEmployeeId(routeSessionInitEmployeeId),
    [nativeAgent, routeEmployeeId, routeSessionInitEmployeeId]
  );
  const selectedEmployeeScopeKey = React.useMemo(
    () =>
      buildRemoteEmployeeSelectionScopeKey({
        deviceId: effectiveRemoteDeviceId,
      }),
    [effectiveRemoteDeviceId, effectiveRemoteWorkspaceTaskScopeId, selectedWorkspaceTaskScopeId]
  );
  const resolveSelectedEmployeeId = React.useCallback(
    () => {
      if (!nativeAgent && isElectronDesktopContext() && !isRemoteScopedLocation()) {
        return installedLocalEmployeeId || '';
      }
      const persistedEmployeeId = readRemoteEmployeeSelection(selectedEmployeeScopeKey);
      return resolveRemoteEmployeeSelection({
        explicitEmployeeId: routeRequestedChatEmployeeId,
        persistedEmployeeId: persistedEmployeeId === ROOT_EMPLOYEE_ID ? null : persistedEmployeeId,
        primaryAssistantId,
        rootEmployeeId: isRemoteScopedLocation() ? '' : ROOT_EMPLOYEE_ID,
      });
    },
    [installedLocalEmployeeId, nativeAgent, primaryAssistantId, routeRequestedChatEmployeeId, selectedEmployeeScopeKey]
  );
  const [selectedAssistantId, setSelectedAssistantId] = React.useState(resolveSelectedEmployeeId);
  const selectedEmployeeScopeRef = React.useRef<string | null>(selectedEmployeeScopeKey);
  const selectedEmployeePrimaryRef = React.useRef(primaryAssistantId);
  React.useEffect(() => {
    const scopeChanged = selectedEmployeeScopeRef.current !== selectedEmployeeScopeKey;
    const previousPrimary = selectedEmployeePrimaryRef.current;
    selectedEmployeeScopeRef.current = selectedEmployeeScopeKey;
    selectedEmployeePrimaryRef.current = primaryAssistantId;
    const resolvedPrimaryChanged = previousPrimary !== primaryAssistantId;
    if (!scopeChanged && !routeRequestedChatEmployeeId && !resolvedPrimaryChanged) {
      return;
    }
    const nextSelectedEmployeeId = resolveSelectedEmployeeId();
    setSelectedAssistantId(current => {
      // Follow late authenticated identity when the current selection was the
      // default. Preserve explicit or independently selected employees.
      if (!scopeChanged && !routeRequestedChatEmployeeId && resolvedPrimaryChanged) {
        return current === previousPrimary || current === ROOT_EMPLOYEE_ID || !current
          ? primaryAssistantId : current;
      }
      return current === nextSelectedEmployeeId ? current : nextSelectedEmployeeId;
    });
  }, [
    primaryAssistantId,
    resolveSelectedEmployeeId,
    routeRequestedChatEmployeeId,
    selectedEmployeeScopeKey,
  ]);
  React.useEffect(() => {
    if (isRemoteScopedPage && !remoteResolvedContext?.resolvedEmployeeId) {
      return;
    }
    persistRemoteEmployeeSelection(selectedEmployeeScopeKey, selectedAssistantId);
  }, [
    isRemoteScopedPage,
    remoteResolvedContext?.resolvedEmployeeId,
    selectedAssistantId,
    selectedEmployeeScopeKey,
  ]);
  const selectedAssistant = React.useMemo(
    () => workspaceAgents.find(agent => agent.id === selectedAssistantId) || null,
    [selectedAssistantId, workspaceAgents]
  );
  React.useEffect(() => {
    if (
      !isRemoteScopedPage ||
      isResolvingRoutedWorkspace ||
      !selectedAssistantId ||
      selectedAssistant ||
      workspaceAgents.length === 0
    ) {
      return;
    }

    // A persisted employee or stored workspace primary can lag a code-backed
    // workspace package. Once the authoritative resource list is available,
    // recover to its primary/first valid employee instead of trapping the user
    // behind a repair card for an agent that cannot exist in this workspace.
    const nextAssistant =
      workspaceAgents.find(agent =>
        computerBootstrapResources.agents.some(resource => resource.id === agent.id)
      ) ?? workspaceAgents[0];
    if (nextAssistant?.id && nextAssistant.id !== selectedAssistantId) {
      setSelectedAssistantId(nextAssistant.id);
    }
  }, [
    isRemoteScopedPage,
    isResolvingRoutedWorkspace,
    selectedAssistant,
    selectedAssistantId,
    workspaceAgents,
    computerBootstrapResources.agents,
  ]);
  const selectedEmployeeRepairNeeded = Boolean(
    isRemoteScopedPage &&
    selectedAssistantId &&
    workspaceAgents.length > 0 &&
    !selectedAssistant &&
    !isResolvingRoutedWorkspace
  );
  const themedEmployeeId =
    (isRemoteScopedPage
      ? [selectedAssistant?.id, selectedAssistantId, primaryAssistantId]
          .find(id => id && id !== ROOT_EMPLOYEE_ID) || ''
      : selectedAssistant?.id || selectedAssistantId || primaryAssistantId || ROOT_EMPLOYEE_ID);
  const employeeId = themedEmployeeId;
  const activeRouteSessionId = React.useMemo(() => {
    if (routeView !== 'chat' || !routeSessionId) {
      return null;
    }
    const trimmed = routeSessionId.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, [routeSessionId, routeView]);
  const concreteRouteSessionId = activeRouteSessionId ?? getCurrentPathChatSessionId();
  React.useEffect(() => {
    writeDevNewChatDebug({
      activeRouteSessionId,
      concreteRouteSessionId,
      pathname: typeof window === 'undefined' ? null : window.location.pathname,
      routeSessionId,
      routeView,
    });
  }, [
    activeRouteSessionId,
    concreteRouteSessionId,
    routeSessionId,
    routeView,
    writeDevNewChatDebug,
  ]);
  const routeChatEmployeeId = routeRequestedChatEmployeeId ?? employeeId;
  const isRemoteScopedRoute = isRemoteScopedLocation();
  const usesWindowsDragRegions = isElectronDesktopContext() && window.electronAPI?.platform === 'win32';
  const useLocalDesktopTransport = Boolean(nativeAgent) || (
    isElectronDesktopContext() && !isRemoteScopedRoute &&
    (!effectiveRemoteDeviceId || effectiveRemoteDeviceId === `agent:${employeeId}`)
  );
  // Desktop stream autostart is device-scoped. Waiting for a non-root employee
  // left mobile new-chat stuck on "Connecting..." whenever the workspace still
  // resolved to root-agent (agents not loaded yet, or an explicit root fallback).
  const remoteScopedChatAgentReady =
    !isRemoteScopedPage || Boolean(effectiveRemoteDeviceId || routeDeviceId);
  const isRemoteLaunchedDesktopView = React.useMemo(() => {
    if (typeof window === 'undefined' || !isRemoteScopedRoute) {
      return false;
    }
    return new URLSearchParams(window.location.search).get('remoteLaunched') === '1';
  }, [isRemoteScopedRoute, routeSessionId, routeView]);
  const sessionLaunchEmployeeId = routeChatEmployeeId;
  const systemVoiceProvider = useProviderSettingsStore(state => state.chatProvider);
  React.useEffect(() => {
    if (!isPrivateNativeRuntimeView() && (!isRemoteScopedPage || remoteScopeAuthReady))
      void useProviderSettingsStore.getState().refresh().catch(() => {});
  }, [isRemoteScopedPage, remoteScopeAuthReady, effectiveRemoteDeviceId]);
  const [resolvedVoiceProvider, setResolvedVoiceProvider] = React.useState<string | null | undefined>(undefined);
  React.useEffect(() => {
    setResolvedVoiceProvider(undefined);
    if (nativeAgent) {
      setResolvedVoiceProvider(nativeAgent.providerSettings?.chatProvider ?? null);
      return;
    }
    if (!sessionLaunchEmployeeId || (isRemoteScopedPage && !remoteScopeAuthReady)) return;
    let cancelled = false;
    void runtimeAPI.getAgent(sessionLaunchEmployeeId).then(agent => {
      if (!cancelled) setResolvedVoiceProvider(agent?.providerSettings?.chatProvider ?? null);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [nativeAgent, sessionLaunchEmployeeId, effectiveRemoteDeviceId, isRemoteScopedPage, remoteScopeAuthReady]);
  const composerVoiceAvailable = useCodexVoiceAvailability(
    resolvedVoiceProvider === null || resolvedVoiceProvider === 'system' ? systemVoiceProvider : resolvedVoiceProvider,
    mobileNativeRuntimeVoiceAvailable(),
    sessionLaunchEmployeeId
  );
  React.useEffect(() => {
    // Load the existing chat and card renderer while the user is on the composer,
    // instead of starting its module waterfall after text or Voice navigation.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        void Promise.all([loadChatDialog(), loadRemoteChatPage()]).catch(() => {});
      });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const workspaceLaunchEmployeeId = React.useMemo(() => {
    const candidates = [sessionLaunchEmployeeId, primaryAssistantId];
    for (const candidate of candidates) {
      const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
      if (!trimmed) {
        continue;
      }
      if (!isDefaultSelectedWorkspace && trimmed === ROOT_EMPLOYEE_ID && !endpointRootAssistantReady) {
        continue;
      }
      return trimmed;
    }
    return null;
  }, [endpointRootAssistantReady, isDefaultSelectedWorkspace, primaryAssistantId, sessionLaunchEmployeeId]);
  const remoteScopedAgentReady =
    !isRemoteScopedRoute || Boolean(effectiveRemoteDeviceId || routeDeviceId);
  const stableSessionLaunchEmployeeId = remoteScopedChatAgentReady ? sessionLaunchEmployeeId : null;
  const [mobileBridgeRuntimeVersion, setMobileBridgeRuntimeVersion] = React.useState(0);
  React.useEffect(() => {
    if (!isRemoteScopedRoute || typeof window === 'undefined') {
      return;
    }
    const handleMobileBridgeRuntimeUpdate = () => {
      setMobileBridgeRuntimeVersion(version => version + 1);
    };
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', handleMobileBridgeRuntimeUpdate);
    window.addEventListener('aglitMobileBridgeReady', handleMobileBridgeRuntimeUpdate);
    const initialProbeTimer = window.setTimeout(handleMobileBridgeRuntimeUpdate, 0);
    return () => {
      window.removeEventListener(
        'aglitMobileBridgeRuntimeUpdated',
        handleMobileBridgeRuntimeUpdate
      );
      window.removeEventListener('aglitMobileBridgeReady', handleMobileBridgeRuntimeUpdate);
      window.clearTimeout(initialProbeTimer);
    };
  }, [isRemoteScopedRoute]);
  const hasCurrentMobileRemoteAuthMaterial = React.useMemo(
    () => isRemoteScopedRoute && detectMobileEmbed() && hasMobileRemoteAuthMaterial(routeDeviceId),
    [isRemoteScopedRoute, mobileBridgeRuntimeVersion, routeDeviceId]
  );
  const remoteScopedDesktopStreamAuthReady =
    remoteRuntimeAuthReady || hasCurrentMobileRemoteAuthMaterial;
  useActiveSessionsStream(isDocumentVisible && (!isRemoteScopedRoute || remoteScopedAgentReady));
  const taskDirectory = useTaskEmployeeDirectory(
    {
      deviceId: taskRouteDeviceId || '',
      employeeId: taskRouteEmployeeId || '',
    },
    isRemoteScopedRoute &&
      Boolean(taskRouteDeviceId && taskRouteEmployeeId)
  );
  const taskWeekRange = React.useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - start.getDay());
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    return { start: start.toISOString(), end: end.toISOString() };
  }, []);
  const shouldLoadTasks =
    !isRemoteScopedRoute ||
    (Boolean(taskRouteDeviceId && taskRouteEmployeeId) &&
      taskDirectory.ready);
  const tasksQuery = useTasks({
    enabled: shouldLoadTasks,
    employeeId: isRemoteScopedRoute ? taskDirectory.collectionScope.employeeId : sessionLaunchEmployeeId,
    deviceId: isRemoteScopedRoute ? taskDirectory.collectionScope.deviceId : null,
    ...(isRemoteScopedRoute
      ? {
          rangeStart: taskWeekRange.start,
          rangeEnd: taskWeekRange.end,
          dateField: 'activity' as const,
        }
      : {}),
  });
  const tasks = tasksQuery.data ?? [];
  // Deterministic remote shell precedence after the top-level auth boundary:
  // concrete chat route > route-scoped recovery/loading > new-chat workspace shell.
  // A concrete session id is immutable routing context, so asynchronous workspace
  // discovery must never replace it with the generic workspace/new-chat surface.
  const hasConcreteChatRoute = Boolean(concreteRouteSessionId);
  const isRouteDeviceUnavailable =
    isRemoteScopedPage && isSelectedDeviceUnavailableError(remoteBootstrapError);
  const isConcreteChatRuntimePending = Boolean(
    isRemoteScopedPage &&
    hasConcreteChatRoute &&
    !remoteScopedAgentReady &&
    !isRouteDeviceUnavailable
  );
  // A transient auth/bootstrap refresh must not replace an already-mounted concrete chat.
  // Replacing this subtree tears down ChatDialog and its persistent WebRTC surface, which loses
  // the draft and forces the desktop stream to reconnect after a browser-tab visibility change.
  const mountedConcreteChatRuntimeSessionRef = React.useRef<string | null>(null);
  if (concreteRouteSessionId && !isConcreteChatRuntimePending) {
    mountedConcreteChatRuntimeSessionRef.current = concreteRouteSessionId;
  }
  const launchAccountScopeKey = useWebChatDockStore(state => state.accountScopeKey);
  const pendingConcreteChatLaunch = useRemoteNewChatLaunchStore(state =>
    concreteRouteSessionId ? state.pendingBySessionId[concreteRouteSessionId] : null
  );
  const hasScopedOptimisticConcreteChatSurface = Boolean(
    concreteRouteSessionId && matchesRemoteNewChatLaunchScope(
      pendingConcreteChatLaunch ??
        useRemoteNewChatLaunchStore.getState().peekLaunch(concreteRouteSessionId),
      {
        sessionId: concreteRouteSessionId,
        deviceId: effectiveRemoteDeviceId,
        accountScopeKey: launchAccountScopeKey,
        employeeId: sessionLaunchEmployeeId || primaryAssistantId,
      }
    )
  );
  const shouldShowConcreteChatRuntimeLoading = Boolean(
    isConcreteChatRuntimePending &&
    mountedConcreteChatRuntimeSessionRef.current !== concreteRouteSessionId &&
    !hasScopedOptimisticConcreteChatSurface
  );
  const shouldShowWorkspaceLoading =
    isRemoteScopedPage && !hasConcreteChatRoute && !effectiveRemoteDeviceId;
  const employeeConnectionPending =
    isRemoteScopedPage && (shouldShowWorkspaceLoading || !remoteScopedDesktopStreamAuthReady);
  React.useEffect(() => {
    if (typeof window === 'undefined' || !isRemoteScopedPage) {
      return;
    }
    (window as any).__AGLIT_MAIN_DEBUG__ = {
      sourceMarker: 'NewChatPage',
      shouldShowWorkspaceLoading,
      isResolvingRoutedWorkspace,
      remoteScopedAgentReady,
      selectedWorkspaceTaskScopeId,
      effectiveRemoteWorkspaceTaskScopeId,
      sessionLaunchEmployeeId,
      primaryAssistantId,
      selectedAssistantId,
      workspaceAgentCount: workspaceAgents.length,
      workspaceReferenceAgentCount: computerBootstrapResources.agents.length,
      isDefaultSelectedWorkspace,
      selectedWorkspaceId: selectedWorkspace.id,
      routeDeviceId,
      remoteScopeDeviceId,
      remoteHeaderSelectedDeviceId,
      remoteResolvedContext,
      updatedAt: Date.now(),
    };
    return () => {
      const current = (window as any).__AGLIT_MAIN_DEBUG__;
      if (current?.sourceMarker === 'NewChatPage') {
        delete (window as any).__AGLIT_MAIN_DEBUG__;
      }
    };
  }, [
    employeeId,
    isDefaultSelectedWorkspace,
    isRemoteScopedPage,
    isResolvingRoutedWorkspace,
    primaryAssistantId,
    remoteHeaderSelectedDeviceId,
    remoteResolvedContext,
    remoteScopeDeviceId,
    remoteScopedAgentReady,
    routeDeviceId,
    selectedAssistantId,
    selectedWorkspace.id,
    effectiveRemoteWorkspaceTaskScopeId,
    selectedWorkspaceTaskScopeId,
    shouldShowWorkspaceLoading,
    workspaceAgents.length,
    computerBootstrapResources.agents.length,
  ]);
  const selectedAgentRecord = React.useMemo(
    () => agents.find(candidate => candidate.id === employeeId) || null,
    [employeeId, agents]
  );
  const primaryAssistantAgentRecord = React.useMemo(
    () =>
      agents.find(candidate =>
        matchesPrimaryAssistantEmployeeId(primaryAssistantId, { id: candidate.id })
      ) || null,
    [agents, primaryAssistantId]
  );
  const referencePrimaryAgent = React.useMemo(
    () =>
      !isDefaultSelectedWorkspace
        ? (computerBootstrapResources.agents.find(agent =>
            matchesPrimaryAssistantEmployeeId(primaryAssistantId, { id: agent.id })
          ) ?? null)
        : null,
    [isDefaultSelectedWorkspace, primaryAssistantId, computerBootstrapResources.agents]
  );
  const referencePrimaryAgentName = referencePrimaryAgent?.name;
  const selectedAgentRecordName = selectedAgentRecord?.name?.trim();
  const selectedAgentRecordDescription =
    selectedAgentRecord?.shortDescription?.trim() || selectedAgentRecord?.description?.trim();
  const agentDisplayName =
    nativeAgent ? nativeAgent.name?.trim() || 'Your mini computer' :
    (employeeId === primaryAssistantId
      ? stripTrailingWorkspaceSuffix(selectedWorkspace.primaryAssistantName) ||
        stripTrailingWorkspaceSuffix(remotePrimaryAssistant?.name?.trim()) ||
        stripTrailingWorkspaceSuffix(referencePrimaryAgentName) ||
        'Assistant'
      : selectedAssistant?.name?.trim() || selectedAgentRecordName) ||
    stripTrailingWorkspaceSuffix(referencePrimaryAgentName) ||
    stripTrailingWorkspaceSuffix(selectedWorkspace.primaryAssistantName) ||
    'Assistant';
  const openAgentConfigForTarget = useAgentConfigStore(state => state.openForTarget);
  React.useEffect(() => {
    const openRemoteSettings = (event: Event) => {
      if (runtimeAPI.getContext() !== 'remote') return;
      const id = (event as CustomEvent<{ employeeId?: unknown }>).detail?.employeeId;
      if (typeof id !== 'string' || !id.trim()) return;
      openAgentConfigForTarget({ employeeId: id });
    };
    window.addEventListener('aglit-remote-agent-settings-request', openRemoteSettings);
    return () => window.removeEventListener('aglit-remote-agent-settings-request', openRemoteSettings);
  }, [openAgentConfigForTarget]);

  const agentDescription = React.useMemo(() => {
    if (nativeAgent) return nativeAgent.shortDescription?.trim() || nativeAgent.description?.trim() || '';
    const workspaceDescription =
      employeeId === primaryAssistantId
        ? selectedWorkspace.primaryAssistantShortDescription?.trim()
        : undefined;
    const referencePrimaryAgentDescription = referencePrimaryAgent?.description?.trim();
    const selectedAssistantDescription =
      selectedAssistant?.shortDescription?.trim() ||
      selectedAssistant?.description?.trim() ||
      selectedAgentRecordDescription;
    const remoteAssistantDescription =
      employeeId === primaryAssistantId
        ? remotePrimaryAssistant?.shortDescription?.trim() ||
          remotePrimaryAssistant?.description?.trim()
        : undefined;
    return (
      workspaceDescription ||
      remoteAssistantDescription ||
      referencePrimaryAgentDescription ||
      selectedAssistantDescription ||
      ''
    );
  }, [
    nativeAgent,
    employeeId,
    primaryAssistantId,
    referencePrimaryAgent?.description,
    remotePrimaryAssistant?.description,
    remotePrimaryAssistant?.name,
    remotePrimaryAssistant?.shortDescription,
    selectedAgentRecordDescription,
    selectedAssistant?.description,
    selectedAssistant?.shortDescription,
    selectedWorkspace.primaryAssistantShortDescription,
  ]);
  const isResolvedPrimaryAssistant = Boolean(
    remoteResolvedContext?.resolvedEmployeeId &&
    matchesPrimaryAssistantEmployeeId(primaryAssistantId, {
      id: remoteResolvedContext.resolvedEmployeeId,
    })
  );
  const normalizedPrimaryAssistantName = stripTrailingWorkspaceSuffix(
    selectedWorkspace.primaryAssistantName ||
      remotePrimaryAssistant?.name ||
      referencePrimaryAgentName
  )?.toLowerCase();
  const isNamedPrimaryAssistant =
    Boolean(normalizedPrimaryAssistantName) &&
    [
      remoteResolvedContext?.resolvedAgentName,
      selectedAssistant?.name,
      selectedAgentRecordName,
    ].some(
      name => stripTrailingWorkspaceSuffix(name)?.toLowerCase() === normalizedPrimaryAssistantName
    );
  const fallbackWorkspaceExamplePhrases =
    !isDefaultSelectedWorkspace ||
    matchesPrimaryAssistantEmployeeId(primaryAssistantId, { id: employeeId }) ||
    isResolvedPrimaryAssistant ||
    isNamedPrimaryAssistant
      ? selectedWorkspace.primaryAssistantExamplePhrases
      : undefined;
  const fallbackPrimaryAssistantAgentExamplePhrases =
    fallbackWorkspaceExamplePhrases !== undefined
      ? primaryAssistantAgentRecord?.examplePhrases
      : undefined;
  const agentExamplePhrases = React.useMemo(
    () =>
      nativeAgent ? collectConfiguredExamplePhraseStrings(nativeAgent.examplePhrases) : collectConfiguredExamplePhraseStrings(
        selectedAssistant?.examplePhrases,
        selectedAgentRecord?.examplePhrases,
        remoteResolvedContext?.resolvedAgentExamplePhrases,
        remotePrimaryAssistant?.examplePhrases,
        referencePrimaryAgent?.examplePhrases,
        fallbackWorkspaceExamplePhrases,
        fallbackPrimaryAssistantAgentExamplePhrases
      ),
    [
      nativeAgent,
      fallbackWorkspaceExamplePhrases,
      fallbackPrimaryAssistantAgentExamplePhrases,
      referencePrimaryAgent?.examplePhrases,
      remoteResolvedContext?.resolvedAgentExamplePhrases,
      remotePrimaryAssistant?.examplePhrases,
      selectedAgentRecord?.examplePhrases,
      selectedAssistant?.examplePhrases,
    ]
  );
  const rotatingComposerExamplePhrases = React.useMemo(
    () => agentExamplePhrases.length > 0
      ? agentExamplePhrases
      : collectConfiguredExamplePhraseStrings(DEFAULT_AGENT_EXAMPLE_PHRASES),
    [agentExamplePhrases]
  );
  const rotatingComposerExamplePhrase = useIntervalRotation(
    rotatingComposerExamplePhrases,
    EXAMPLE_PHRASE_ROTATION_INTERVAL_MS
  );
  const composerPlaceholder = React.useMemo(() => {
    if (rotatingComposerExamplePhrase) {
      return buildTryPhraseLabel(
        'Try asking',
        rotatingComposerExamplePhrase,
        MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS
      );
    }
    return `Message ${agentDisplayName}`;
  }, [agentDisplayName, rotatingComposerExamplePhrase]);
  const missingWorkspaceAgentsRefreshRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (isDefaultSelectedWorkspace) {
      missingWorkspaceAgentsRefreshRef.current = null;
      return;
    }
    if (workspaceAgents.length > 0 && primaryAssistantAgentRecord) {
      missingWorkspaceAgentsRefreshRef.current = null;
      return;
    }
    if (missingWorkspaceAgentsRefreshRef.current === selectedWorkspace.id) {
      return;
    }
    missingWorkspaceAgentsRefreshRef.current = selectedWorkspace.id;
    void refreshAgents({ force: true }).catch(error => {
      console.warn('[NewChatPage] Failed to refresh missing workspace agents:', error);
    });
  }, [
    isDefaultSelectedWorkspace,
    primaryAssistantAgentRecord,
    refreshAgents,
    selectedWorkspace.id,
    workspaceAgents.length,
  ]);
  const scopedTasks = React.useMemo(
    () =>
      tasks.filter(task => {
        if (task.isSystemTask === true) {
          return false;
        }
        if (isRemoteScopedPage || !isDefaultSelectedWorkspace) {
          return true;
        }
        return matchesWorkspace(resolveManagedTaskSource(task), selectedWorkspace);
      }),
    [isDefaultSelectedWorkspace, isRemoteScopedPage, selectedWorkspace, tasks]
  );
  const emailTriggerMailboxes = React.useMemo(
    () =>
      Array.from(
        new Set(
          scopedTasks
            .flatMap(task => collectEmailTriggerMailboxes(task, employeeId, agentDisplayName))
            .map(value => value.trim())
        )
      ),
    [agentDisplayName, employeeId, scopedTasks]
  );
  const emailTriggerHint = emailTriggerMailboxes.length > 0;
  const demoDeviceHint = isDemoComputer === true;
  const [mobileEmbedRevision, setMobileEmbedRevision] = React.useState(0);
  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const handleMobileBridgeReady = () => {
      setMobileEmbedRevision(previous => previous + 1);
    };
    window.addEventListener('aglitMobileBridgeReady', handleMobileBridgeReady);
    window.addEventListener('aglitMobileBridgeRuntimeUpdated', handleMobileBridgeReady);
    return () => {
      window.removeEventListener('aglitMobileBridgeReady', handleMobileBridgeReady);
      window.removeEventListener('aglitMobileBridgeRuntimeUpdated', handleMobileBridgeReady);
    };
  }, []);
  const mobileComposerDraftStorageKey = React.useMemo(
    () =>
      buildMobileComposerDraftStorageKey(
        submissionAccount,
        routeDeviceId ?? remoteScopeDeviceId
      ),
    [
      mobileEmbedRevision,
      submissionAccount,
      remoteScopeDeviceId,
      routeDeviceId,
    ]
  );
  const [draft, setDraft] = React.useState(() =>
    readMobileComposerDraft(mobileComposerDraftStorageKey)
  );
  const mobileDraftScopeRef = React.useRef({
    key: mobileComposerDraftStorageKey, generation: 0, revision: 0, value: draft,
  });
  if (mobileDraftScopeRef.current.key !== mobileComposerDraftStorageKey) {
    const restoredDraft = readMobileComposerDraft(mobileComposerDraftStorageKey);
    mobileDraftScopeRef.current = {
      key: mobileComposerDraftStorageKey,
      generation: mobileDraftScopeRef.current.generation + 1,
      revision: 0,
      value: restoredDraft,
    };
    // Reset before commit so the previous account's text cannot paint or persist in this scope.
    setDraft(restoredDraft);
  } else if (mobileDraftScopeRef.current.value !== draft) {
    mobileDraftScopeRef.current.value = draft;
    mobileDraftScopeRef.current.revision += 1;
  }
  const [mobileDraftReadyGeneration, setMobileDraftReadyGeneration] = React.useState<number | null>(null);
  React.useEffect(() => {
    const { generation, revision } = mobileDraftScopeRef.current;
    if (!mobileComposerDraftStorageKey || readMobileComposerDraft(mobileComposerDraftStorageKey)) {
      setMobileDraftReadyGeneration(generation);
      return;
    }
    let cancelled = false;
    void requestMobileComposerDraftFromNative(mobileComposerDraftStorageKey).then(restoredDraft => {
      if (cancelled || mobileDraftScopeRef.current.generation !== generation) return;
      if (mobileDraftScopeRef.current.revision === revision && restoredDraft !== null) {
        setDraft(restoredDraft);
      }
      setMobileDraftReadyGeneration(generation);
    });
    return () => { cancelled = true; };
  }, [mobileComposerDraftStorageKey]);
  React.useEffect(() => {
    // Do not overwrite native-only saved text with the empty initial composer while restoring.
    // A new user edit owns this scope immediately and supersedes any delayed restore.
    if (mobileDraftReadyGeneration !== mobileDraftScopeRef.current.generation &&
      mobileDraftScopeRef.current.revision === 0) return;
    persistMobileComposerDraft(mobileComposerDraftStorageKey, draft);
    if (mobileComposerDraftStorageKey) {
      persistMobileComposerDraftToNative(mobileComposerDraftStorageKey, draft);
    }
  }, [draft, mobileComposerDraftStorageKey, mobileDraftReadyGeneration]);
  const [draftSessionId, setDraftSessionId] = React.useState<string | null>(null);
  const [desktopStreamStartState, setDesktopStreamStartState] = React.useState<
    'idle' | 'starting' | 'ready' | 'error'
  >('idle');
  const [desktopStreamStartMessage, setDesktopStreamStartMessage] = React.useState<string | null>(
    null
  );
  const desktopStreamAutostartSessionRef = React.useRef<string | null>(null);
  const [desktopAutostartLeaseRetryVersion, setDesktopAutostartLeaseRetryVersion] =
    React.useState(0);
  const desktopAutostartLeaseRetryTimerRef = React.useRef<number | null>(null);
  const desktopAutostartFailureCountsRef = React.useRef<Map<string, number>>(new Map());
  const desktopStreamStartPromiseRef =
    React.useRef<Promise<DesktopStreamStartResult | null> | null>(null);
  const desktopAutostartOwnerIdRef = React.useRef(createDesktopAutostartOwnerId());
  React.useEffect(
    () => () => {
      if (desktopAutostartLeaseRetryTimerRef.current !== null) {
        window.clearTimeout(desktopAutostartLeaseRetryTimerRef.current);
      }
    },
    []
  );
  React.useEffect(() => {
    if (isDocumentVisible || desktopAutostartLeaseRetryTimerRef.current === null) {
      return;
    }
    window.clearTimeout(desktopAutostartLeaseRetryTimerRef.current);
    desktopAutostartLeaseRetryTimerRef.current = null;
    desktopStreamAutostartSessionRef.current = null;
  }, [isDocumentVisible]);
  const [initializingSession, setInitializingSession] = React.useState(false);
  const [launchingText, setLaunchingText] = React.useState(false);
  const { pendingSubmission, beginSubmission, hideSubmission, endSubmission } =
    useNewChatSubmissionPreview();
  const {
    retain: retainSubmissionHandoff,
    select: selectSubmissionHandoff,
    release: releaseSubmissionHandoff,
    clear: clearSubmissionHandoff,
  } =
    useNewChatSubmissionHandoff();
  const [launchingVoice, setLaunchingVoice] = React.useState(false);
  const [inlineVoiceSession, setInlineVoiceSession] = React.useState<{
    sessionId: string;
    employeeId: string;
  } | null>(null);
  const [todoDialogOpen, setTodoDialogOpen] = React.useState(false);
  const [todoDialogMounted, setTodoDialogMounted] = React.useState(false);
  React.useEffect(() => { if (todoDialogOpen) setTodoDialogMounted(true); }, [todoDialogOpen]);
  const [queuedMessages, setQueuedMessages] = React.useState<SessionTodoItem[]>([]);
  const queuedPendingCount = React.useMemo(
    () => deriveQueuedTodoPendingCount({ items: queuedMessages }) ?? 0,
    [queuedMessages]
  );
  const [focusedLiveStreamId, setFocusedLiveStreamId] = React.useState<string | null>(null);
  const [participantDesktopOpenScope, setParticipantDesktopOpenScope] = React.useState<
    string | null
  >(null);
  const [fullscreenLiveStreamId, setFullscreenLiveStreamId] = React.useState<string | null>(null);
  const [configuredStreamLaunchState, setConfiguredStreamLaunchState] = React.useState<
    Record<string, 'starting' | 'error'>
  >({});
  const configuredStreamAutostartKeysRef = React.useRef<Set<string>>(new Set());
  const configuredSideStreamAutostartKeysRef = React.useRef<Set<string>>(new Set());
  const [preservedStreamSessionId, setPreservedStreamSessionId] = React.useState<string | null>(
    null
  );
  const liveStreamHydrationStateRef = React.useRef<
    Record<
      string,
      {
        inflight: boolean;
        lastHydratedAt: number;
        hydratedOnce: boolean;
        hasVisualFrames?: boolean;
        hasVisualCandidates?: boolean;
      }
    >
  >({});
  const configuredStreamMetadataRepairKeysRef = React.useRef<Set<string>>(new Set());
  const streamSessionIdRef = React.useRef<string | null>(null);
  const chatDrawerElementRef = React.useRef<HTMLElement | null>(null);
  const [chatPanelWidth, setChatPanelWidth] = React.useState(NEW_CHAT_PANEL_DEFAULT_WIDTH_PX);
  const lastStreamWorkspaceKeyRef = React.useRef<string | null>(null);
  const [chatsDrawerOpen, setChatsDrawerOpen] = React.useState(false);
  const openMiniChat = useWebChatDockStore(state => state.openChat);
  const draftSessionPromiseRef = React.useRef<Promise<string | null> | null>(null);
  const newMiniChatPromiseRef = React.useRef<Promise<void> | null>(null);
  const createdSessionEmployeeIdsRef = React.useRef<Record<string, string>>({});
  const getCreatedSessionEmployeeId = React.useCallback(
    (sessionId: string, fallbackEmployeeId: string | null | undefined): string | null => {
      return (
        normalizeSessionEmployeeId(createdSessionEmployeeIdsRef.current[sessionId]) ??
        normalizeSessionEmployeeId(fallbackEmployeeId)
      );
    },
    []
  );

  const themeSurfaceClassName =
    "before:absolute before:inset-0 before:bg-[radial-gradient(circle_at_top_right,rgba(23,23,23,0.05),transparent_34%),radial-gradient(circle_at_bottom_left,rgba(115,115,115,0.08),transparent_28%)] before:content-['']";

  const deviceDesktopEmployeeId = useDeviceDesktopEmployeeId({
    deviceId: effectiveRemoteDeviceId,
  });
  const streamOnlySessionId = React.useMemo(() => {
    return buildRemoteDesktopStreamSessionId({
      employeeId: stableSessionLaunchEmployeeId,
      deviceId: useLocalDesktopTransport ? null : effectiveRemoteDeviceId,
      remoteScoped: isRemoteScopedRoute,
    });
  }, [
    nativeAgent,
    useLocalDesktopTransport,
    effectiveRemoteDeviceId,
    effectiveRemoteWorkspaceTaskScopeId,
    isRemoteScopedRoute,
    selectedWorkspace.id,
    stableSessionLaunchEmployeeId,
  ]);
  const isElectronDefaultStreamOnlySession = React.useCallback(
    (sessionId?: string | null) => {
      const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
      return (
        isElectronDesktopContext() &&
        !isRemoteScopedRoute &&
        normalizedSessionId.startsWith('stream-only-') &&
        normalizedSessionId.includes('-default-device-') &&
        normalizedSessionId.endsWith('-root-agent')
      );
    },
    [isRemoteScopedRoute]
  );
  const preferredStreamSessionId = activeRouteSessionId ?? draftSessionId ?? streamOnlySessionId;
  const selectedLiveStreamDeviceId = useLocalDesktopTransport ? null : effectiveRemoteDeviceId;
  const previousRemoteDeviceIdRef = React.useRef<string | null>(selectedLiveStreamDeviceId);
  React.useEffect(() => {
    const previousDeviceId = previousRemoteDeviceIdRef.current;
    previousRemoteDeviceIdRef.current = selectedLiveStreamDeviceId;
    if (
      previousDeviceId &&
      selectedLiveStreamDeviceId &&
      previousDeviceId !== selectedLiveStreamDeviceId
    ) {
      setPreservedStreamSessionId(null);
    }
  }, [selectedLiveStreamDeviceId]);
  const preferredLiveStreamMap = useLiveStreamStore(state =>
    preferredStreamSessionId ? (state.streams[preferredStreamSessionId] ?? null) : null
  );
  const streamSessionId = isRemoteScopedRoute
    ? streamOnlySessionId
    : hasLiveStreamEntries(preferredLiveStreamMap)
      ? preferredStreamSessionId
      : (preservedStreamSessionId ?? preferredStreamSessionId);
  const todoSessionId = activeRouteSessionId ?? draftSessionId;
  const attachmentSessionId =
    activeRouteSessionId ?? draftSessionId ?? PENDING_NEW_CHAT_SESSION_KEY;
  const attachmentKey = useAttachmentStorageKey(attachmentSessionId, effectiveRemoteDeviceId);
  const pendingDraftAttachmentKey = useAttachmentStorageKey(PENDING_NEW_CHAT_SESSION_KEY, effectiveRemoteDeviceId);
  const requestedProjectEmployeeId = workspaceLaunchEmployeeId || sessionLaunchEmployeeId || employeeId;
  // Project arguments must use the same admitted device owner as their transport,
  // not the template that can be present while New Chat is bootstrapping.
  const projectEmployeeId = isRemoteScopedRoute && !remoteScopeAuthReady ? null
    : requestedProjectEmployeeId === ROOT_EMPLOYEE_ID
      ? (isRemoteScopedRoute ? deviceDesktopEmployeeId : installedLocalEmployeeId)
      : requestedProjectEmployeeId;
  const projectScopeKey = JSON.stringify([submissionAccount, effectiveRemoteDeviceId ?? 'local', projectEmployeeId, selectedWorkspace.id]);
  const [projectDirectoryPreference, selectProjectDirectory, registeredProjects, projectPreferenceError] = useNewChatProjectDirectory(projectScopeKey, {employeeId: projectEmployeeId, deviceId: selectedLiveStreamDeviceId, teamId: selectedWorkspace.teamId || undefined});
  const [projectAvailability, setProjectAvailability] = React.useState({ scope: '', available: false });
  const reportProjectAvailability = React.useCallback((available: boolean) => {
    setProjectAvailability({ scope: projectScopeKey, available });
  }, [projectScopeKey]);
  const selectedProjectDirectory = projectAvailability.scope === projectScopeKey && projectAvailability.available
    ? projectDirectoryPreference : null;
  const [projectPickerOpen, setProjectPickerOpen] = React.useState(false);
  const createdSessionDirectoriesRef = React.useRef<Record<string, string | null>>({});
  const draftProjectDirectoryRef = React.useRef<string | null>(null);
  const draftAttachmentScopeKey = JSON.stringify([pendingDraftAttachmentKey, selectedWorkspace.id]);
  const draftAttachmentScopeRef = React.useRef({ key: draftAttachmentScopeKey, generation: 0 });
  if (draftAttachmentScopeRef.current.key !== draftAttachmentScopeKey) {
    draftAttachmentScopeRef.current = {
      key: draftAttachmentScopeKey,
      generation: draftAttachmentScopeRef.current.generation + 1,
    };
    draftSessionPromiseRef.current = null;
    setDraftSessionId(null);
    setInitializingSession(false);
  }
  const draftSessionRunActive = useSessionStreamingStore(state =>
    draftSessionId ? state.getActivityState(draftSessionId).isRunActive : false
  );
  const pendingAttachments = useAttachmentStore(state =>
    normalizePendingAttachments(state.attachments[attachmentKey])
  );
  const pendingAttachment = pendingAttachments[0] ?? null;
  const liveStreamMap = useLiveStreamStore(state =>
    streamSessionId ? (state.streams[streamSessionId] ?? null) : null
  );
  const currentLiveStreams = React.useMemo<LiveStream[]>(
    () => (liveStreamMap ? Object.values(liveStreamMap) : []),
    [liveStreamMap]
  );
  const allLiveStreamMaps = useLiveStreamStore(state => state.streams);
  const latestDesktopStreamSessionId = React.useMemo(() => {
    let bestSessionId: string | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const [sessionId, streamMap] of Object.entries(allLiveStreamMaps)) {
      for (const stream of Object.values(streamMap ?? {})) {
        if (!isDesktopLiveStream(stream)) {
          continue;
        }
        if (isElectronDefaultStreamOnlySession(stream.sessionId || sessionId)) {
          continue;
        }
        if (
          isRemoteScopedRoute &&
          !liveStreamSessionBelongsToRemoteDevice({
            sessionId: stream.sessionId || sessionId,
            deviceId: selectedLiveStreamDeviceId,
          })
        ) {
          continue;
        }
        const timestamp =
          typeof stream.updatedAt === 'number'
            ? stream.updatedAt
            : typeof stream.timestamp === 'number'
              ? stream.timestamp
              : 0;
        const score = (stream.status === 'running' ? 10_000_000_000_000 : 0) + timestamp;
        if (score > bestScore) {
          bestScore = score;
          bestSessionId = stream.sessionId || sessionId;
        }
      }
    }
    return bestSessionId;
  }, [
    allLiveStreamMaps,
    isElectronDefaultStreamOnlySession,
    isRemoteScopedRoute,
    selectedLiveStreamDeviceId,
  ]);
  const streamSessionIdsForDisplay = React.useMemo(() => {
    const ids = [
      streamSessionId,
      preferredStreamSessionId,
      streamOnlySessionId,
      concreteRouteSessionId,
      activeRouteSessionId,
      draftSessionId,
      attachmentSessionId,
      latestDesktopStreamSessionId,
      preservedStreamSessionId,
    ].filter(
      (sessionId): sessionId is string =>
        typeof sessionId === 'string' &&
        sessionId.length > 0 &&
        liveStreamSessionBelongsToRemoteDevice({
          sessionId,
          deviceId: selectedLiveStreamDeviceId,
        })
    );
    return [...new Set(ids)];
  }, [
    activeRouteSessionId,
    attachmentSessionId,
    concreteRouteSessionId,
    draftSessionId,
    latestDesktopStreamSessionId,
    preferredStreamSessionId,
    preservedStreamSessionId,
    selectedLiveStreamDeviceId,
    streamOnlySessionId,
    streamSessionId,
  ]);
  const liveStreams = React.useMemo<LiveStream[]>(() => {
    const streams: LiveStream[] = [];
    const seen = new Set<string>();
    for (const sessionId of streamSessionIdsForDisplay) {
      const streamMap = allLiveStreamMaps[sessionId];
      if (!streamMap) {
        continue;
      }
      for (const stream of Object.values(streamMap)) {
        const key = `${stream.sessionId || sessionId}\u001f${stream.streamId}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        streams.push(stream);
      }
    }
    return streams.sort(compareStreamThumbnailOrder);
  }, [allLiveStreamMaps, streamSessionIdsForDisplay]);
  const liveStreamsRef = React.useRef<LiveStream[]>([]);
  React.useEffect(() => {
    streamSessionIdRef.current = streamSessionId ?? null;
  }, [streamSessionId]);
  React.useEffect(() => {
    liveStreamsRef.current = liveStreams;
  }, [liveStreams]);
  React.useEffect(() => {
    if (!streamSessionId || currentLiveStreams.length === 0) {
      return;
    }
    const hasCurrentDesktopStream = currentLiveStreams.some(isDesktopLiveStream);
    if (hasCurrentDesktopStream) {
      setPreservedStreamSessionId(streamSessionId);
    }
  }, [currentLiveStreams, preservedStreamSessionId, streamSessionId]);
  const markSessionEnded = useSessionStreamingStore(state => state.markSessionEnded);
  const { forceHydrateLiveStreams } = useLiveStreams({
    employeeId: isRemoteScopedRoute ? (deviceDesktopEmployeeId ?? undefined) : stableSessionLaunchEmployeeId,
    currentSessionId: streamSessionId,
    currentSessionEmployeeId: isRemoteScopedRoute
      ? (deviceDesktopEmployeeId ?? undefined)
      : stableSessionLaunchEmployeeId,
    resolvedEmployeeId: isRemoteScopedRoute
      ? (deviceDesktopEmployeeId ?? undefined)
      : stableSessionLaunchEmployeeId,
    sessionId: streamSessionId,
    sessionIdRef: streamSessionIdRef,
    liveStreamHydrationStateRef,
    markSessionEnded,
    liveStreamHydrationTail: NEW_CHAT_LIVE_STREAM_HYDRATION_TAIL,
  });
  const focusedLiveStreamRequest = useFocusedLiveStreamStore(state => state.request);
  const selectedLiveStreamId = useFocusedLiveStreamStore(state => {
    const sessionIds = [
      streamSessionId,
      preferredStreamSessionId,
      streamOnlySessionId,
      concreteRouteSessionId,
      activeRouteSessionId,
    ];
    for (const sessionId of sessionIds) {
      const selectedId =
        typeof sessionId === 'string' && sessionId.trim()
          ? state.selectedStreamIds[sessionId.trim()]
          : null;
      if (selectedId) {
        return selectedId;
      }
    }
    return null;
  });
  const setSelectedLiveStream = useFocusedLiveStreamStore(state => state.setSelectedStream);
  const clearFocusedLiveStreamRequest = useFocusedLiveStreamStore(state => state.clearRequest);
  const focusedLiveStream = React.useMemo(
    () => liveStreams.find(stream => stream.streamId === focusedLiveStreamId) ?? null,
    [focusedLiveStreamId, liveStreams]
  );
  const desktopLiveStream = React.useMemo(() => {
    const scopedDesktopStreams = liveStreams.filter(stream => {
      if (!isDesktopLiveStream(stream)) {
        return false;
      }
      if (isElectronDefaultStreamOnlySession(stream.sessionId)) {
        return false;
      }
      if (!isRemoteScopedRoute) {
        return true;
      }
      // Agent identity routes chat execution; it does not own the device desktop.
      // `liveStreams` has already been restricted to session IDs belonging to the
      // selected device. The stage overrides signaling with the stable stream-only
      // owner, so retain the same live event while route/session state changes.
      return true;
    });
    return (
      scopedDesktopStreams.find(stream => stream.status === 'running') ??
      scopedDesktopStreams[0] ??
      null
    );
  }, [isElectronDefaultStreamOnlySession, isRemoteScopedRoute, liveStreams]);
  React.useEffect(() => {
    if (!focusedLiveStreamRequest) {
      return;
    }
    const requestSessionId = focusedLiveStreamRequest.sessionId.trim();
    const requestMatchesSurface =
      requestSessionId === streamSessionId ||
      requestSessionId === preferredStreamSessionId ||
      requestSessionId === streamOnlySessionId ||
      requestSessionId === concreteRouteSessionId ||
      requestSessionId === activeRouteSessionId ||
      liveStreams.some(stream => stream.streamId === focusedLiveStreamRequest.streamId);
    if (!requestMatchesSurface) {
      return;
    }
    setFocusedLiveStreamId(focusedLiveStreamRequest.streamId);
    clearFocusedLiveStreamRequest(focusedLiveStreamRequest.nonce);
  }, [
    activeRouteSessionId,
    clearFocusedLiveStreamRequest,
    concreteRouteSessionId,
    focusedLiveStreamRequest,
    liveStreams,
    preferredStreamSessionId,
    streamOnlySessionId,
    streamSessionId,
  ]);
  React.useEffect(() => {
    if (
      !selectedLiveStreamId ||
      !liveStreams.some(stream => stream.streamId === selectedLiveStreamId)
    ) {
      return;
    }
    setFocusedLiveStreamId(selectedLiveStreamId);
  }, [liveStreams, selectedLiveStreamId]);
  React.useEffect(() => {
    if (!focusedLiveStream || !focusedLiveStreamRequest) {
      return;
    }
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      return;
    }
    const focusStream = () => {
      const activeElement = document.activeElement;
      if (
        activeElement instanceof HTMLElement &&
        (activeElement.matches('input, textarea, [contenteditable="true"]') ||
          activeElement.closest('[contenteditable="true"]'))
      ) {
        return;
      }
      const streamContainer = document.querySelector<HTMLElement>(
        '[data-testid="webrtc-live-stream-interactive-container"]'
      );
      streamContainer?.focus();
    };
    const frameId = window.requestAnimationFrame(focusStream);
    const timerId = window.setTimeout(focusStream, 250);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(timerId);
    };
  }, [focusedLiveStream, focusedLiveStreamRequest]);
  const configuredWorkspaceStreams = React.useMemo(
    () =>
      (Array.isArray(selectedWorkspace.runtimeConfig?.startStreams)
        ? selectedWorkspace.runtimeConfig.startStreams
        : []
      )
        .filter(isWorkspaceConfiguredStream)
        .filter(
          (stream, index, streams): stream is WorkspaceConfiguredStream =>
            streams.findIndex(candidate => candidate.id === stream.id) === index
        ),
    [selectedWorkspace.runtimeConfig]
  );
  const visibleConfiguredStreams = React.useMemo(
    () =>
      configuredWorkspaceStreams.filter(
        stream => stream.layout !== 'hidden' && !isSuppressedNewChatConfiguredStream(stream)
      ),
    [configuredWorkspaceStreams]
  );
  const hiddenConfiguredStreams = React.useMemo(
    () =>
      configuredWorkspaceStreams.filter(
        stream => stream.layout === 'hidden' || isSuppressedNewChatConfiguredStream(stream)
      ),
    [configuredWorkspaceStreams]
  );
  const configuredFocusedStreams = React.useMemo(() => {
    const defaultFocusedStreamId =
      typeof selectedWorkspace.runtimeConfig?.defaultFocusedStreamId === 'string'
        ? selectedWorkspace.runtimeConfig.defaultFocusedStreamId.trim()
        : '';
    const focused = visibleConfiguredStreams.filter(
      stream =>
        stream.id === defaultFocusedStreamId ||
        stream.layout === 'focused' ||
        (!defaultFocusedStreamId && stream.layout !== 'side')
    );
    return focused.length > 0 ? focused : visibleConfiguredStreams.slice(0, 1);
  }, [selectedWorkspace.runtimeConfig?.defaultFocusedStreamId, visibleConfiguredStreams]);
  const configuredDesktopStream = React.useMemo(
    () =>
      configuredFocusedStreams.find(stream => getConfiguredStreamKind(stream) === 'desktop') ??
      visibleConfiguredStreams.find(stream => getConfiguredStreamKind(stream) === 'desktop') ??
      null,
    [configuredFocusedStreams, visibleConfiguredStreams]
  );
  const configuredDesktopLiveStream = React.useMemo(
    () =>
      configuredDesktopStream
        ? getBestConfiguredLiveStreamMatch(configuredDesktopStream, liveStreams)
        : null,
    [configuredDesktopStream, liveStreams]
  );
  const canAutostartConfiguredWorkspaceStreams = React.useMemo(() => {
    if (isRemoteScopedLocation()) return Boolean(effectiveRemoteDeviceId && remoteScopeAuthReady);
    return !isDefaultSelectedWorkspace;
  }, [
    isDefaultSelectedWorkspace,
    remoteScopeAuthReady,
    remoteHeaderDevices,
    effectiveRemoteDeviceId,
    effectiveRemoteWorkspaceTaskScopeId,
    selectedWorkspace,
  ]);
  const configuredPrimaryLiveStream = React.useMemo(() => {
    for (const configuredStream of configuredFocusedStreams) {
      const match = getBestConfiguredLiveStreamMatch(configuredStream, liveStreams);
      if (match) {
        return match;
      }
    }
    return null;
  }, [configuredFocusedStreams, liveStreams]);
  const hasConfiguredWorkspaceStreams = visibleConfiguredStreams.length > 0;
  const isMobileEmbeddedNewChat = detectMobileEmbed();
  const embeddedLiveStream = React.useMemo(
    () =>
      (isRemoteScopedRoute ? desktopLiveStream : null) ??
      (isAppLikeLiveStream(focusedLiveStream) ? null : focusedLiveStream) ??
      (isAppLikeLiveStream(configuredPrimaryLiveStream) ? null : configuredPrimaryLiveStream) ??
      configuredDesktopLiveStream ??
      desktopLiveStream ??
      (isMobileEmbeddedNewChat
        ? (liveStreams.find(isDesktopLiveStream) ?? liveStreams[0] ?? null)
        : null) ??
      (!hasConfiguredWorkspaceStreams ? liveStreams[0] : null) ??
      null,
    [
      configuredDesktopLiveStream,
      configuredPrimaryLiveStream,
      desktopLiveStream,
      focusedLiveStream,
      hasConfiguredWorkspaceStreams,
      isMobileEmbeddedNewChat,
      isRemoteScopedRoute,
      liveStreams,
    ]
  );
  const retainedRemoteDesktopStreamRef = React.useRef<LiveStream | null>(null);
  if (isRemoteScopedRoute && embeddedLiveStream && isDesktopLiveStream(embeddedLiveStream)) {
    retainedRemoteDesktopStreamRef.current = embeddedLiveStream;
  }
  const retainedRemoteDesktopStream = retainedRemoteDesktopStreamRef.current;
  const stableEmbeddedLiveStream =
    embeddedLiveStream ??
    (isRemoteScopedRoute &&
    retainedRemoteDesktopStream &&
    liveStreamSessionBelongsToRemoteDevice({
      sessionId: retainedRemoteDesktopStream.sessionId,
      deviceId: selectedLiveStreamDeviceId,
    })
      ? retainedRemoteDesktopStream
      : null);
  const startScriptsById = React.useMemo(() => {
    const scripts = new Map<string, NonNullable<AglitWorkspaceStartStream['startScript']>>();
    const runtimeScripts = selectedWorkspace.runtimeConfig?.startScripts;
    if (Array.isArray(runtimeScripts)) {
      for (const script of runtimeScripts) {
        if (isStartScriptObject(script) && typeof script.id === 'string' && script.id.trim()) {
          scripts.set(script.id.trim(), script);
        }
      }
    }
    return scripts;
  }, [selectedWorkspace.runtimeConfig?.startScripts]);
  React.useEffect(() => {
    const workspaceKey = `${
      effectiveRemoteWorkspaceTaskScopeId || selectedWorkspace.id || 'default'
    }:${selectedAssistantId || ''}`;
    if (lastStreamWorkspaceKeyRef.current === null) {
      lastStreamWorkspaceKeyRef.current = workspaceKey;
      return;
    }
    if (lastStreamWorkspaceKeyRef.current === workspaceKey) {
      return;
    }
    lastStreamWorkspaceKeyRef.current = workspaceKey;
    setPreservedStreamSessionId(null);
    setFocusedLiveStreamId(null);
    setFullscreenLiveStreamId(null);
    setConfiguredStreamLaunchState({});
    configuredStreamAutostartKeysRef.current.clear();
    configuredSideStreamAutostartKeysRef.current.clear();
    configuredStreamMetadataRepairKeysRef.current.clear();
    liveStreamHydrationStateRef.current = {};
  }, [effectiveRemoteWorkspaceTaskScopeId, selectedAssistantId, selectedWorkspace.id]);
  const expandedLiveStream = React.useMemo(
    () => liveStreams.find(stream => stream.streamId === fullscreenLiveStreamId) ?? null,
    [fullscreenLiveStreamId, liveStreams]
  );
  const streamStageElementRef = React.useRef<HTMLDivElement | null>(null);
  const [avatarMonitorTarget, setAvatarMonitorTarget] = React.useState<HTMLElement | null>(null);
  useAvatarMonitorPlacement(streamStageElementRef, avatarMonitorTarget);
  React.useEffect(() => {
    if (avatarMonitorTarget && fullscreenLiveStreamId) setFullscreenLiveStreamId(null);
  }, [avatarMonitorTarget, fullscreenLiveStreamId]);
  const isCompactStreamViewport = useCompactStreamViewport();
  const handleFocusLiveStream = React.useCallback(
    (targetSessionId: string | null, streamId: string, options?: { requestRetry?: boolean }) => {
      if (!streamId) {
        return;
      }
      if (openNativeMobileDesktop(liveStreams.find(stream => stream.streamId === streamId))) return;
      setFocusedLiveStreamId(streamId);
      if (isCompactStreamViewport) {
        setFullscreenLiveStreamId(streamId);
      }
      if (!targetSessionId) {
        return;
      }
      setSelectedLiveStream({ sessionId: targetSessionId, streamId });
      if (streamSessionId && streamSessionId !== targetSessionId) {
        setSelectedLiveStream({ sessionId: streamSessionId, streamId });
      }
      if (options?.requestRetry !== false) {
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(targetSessionId, streamId));
      }
      forceHydrateLiveStreams(targetSessionId, stableSessionLaunchEmployeeId);
    },
    [
      forceHydrateLiveStreams,
      isCompactStreamViewport,
      liveStreams,
      setSelectedLiveStream,
      stableSessionLaunchEmployeeId,
      streamSessionId,
    ]
  );
  const handleSelectLiveStreamTile = React.useCallback(
    (streamId: string, requestedSessionId?: string | null) => {
      setParticipantDesktopOpenScope(null);
      const selectedStream = liveStreams.find(stream => stream.streamId === streamId) ?? null;
      const targetSessionId =
        requestedSessionId?.trim() || selectedStream?.sessionId?.trim() || streamSessionId;
      if (selectedStream &&
          (isAppLikeLiveStream(selectedStream) || isBrowserLikeLiveStream(selectedStream))) {
        // Picker tiles retain exact native stream bindings, including secondary
        // approval windows. Reuse the same checked, device-scoped activation as
        // saved previews instead of rebinding the app's arbitrary main window.
        void focusLiveStreamPreviewTarget({
          stream: selectedStream,
          employeeId: stableSessionLaunchEmployeeId,
          sessionId: targetSessionId,
          deviceId: selectedLiveStreamDeviceId,
        }).then(focused => {
          if (!focused) throw new Error('Selected stream has no exact focus target.');
        }).catch(error => {
          console.warn('[NewChatPage] Failed to focus selected stream target:', error);
          showError('Unable to focus that window. Select it again to retry.');
        });
        if (isAppLikeLiveStream(selectedStream)) {
          if (desktopLiveStream) {
            handleFocusLiveStream(
              desktopLiveStream.sessionId?.trim() || targetSessionId,
              desktopLiveStream.streamId,
              { requestRetry: false }
            );
          }
          return;
        }
      }
      handleFocusLiveStream(targetSessionId, streamId, {
        requestRetry:
          isBrowserLikeLiveStream(selectedStream) || isAppLikeLiveStream(selectedStream),
      });
    },
    [
      desktopLiveStream,
      selectedLiveStreamDeviceId,
      showError,
      handleFocusLiveStream,
      liveStreams,
      stableSessionLaunchEmployeeId,
      streamSessionId,
    ]
  );
  const handleOpenStreamFromStage = React.useCallback(
    (targetSessionId: string, streamId: string) => {
      handleSelectLiveStreamTile(streamId, targetSessionId);
    },
    [handleSelectLiveStreamTile]
  );
  const initialDesktopPlaceholderStream = React.useMemo<WorkspaceConfiguredStream | null>(
    () =>
      isRemoteScopedRoute || isMobileEmbeddedNewChat || useLocalDesktopTransport
        ? ({
            id: 'initial-desktop',
            displayName: 'Desktop',
            type: 'desktop',
            alias: 'desktop',
            layout: 'focused',
          } as WorkspaceConfiguredStream)
        : null,
    [isMobileEmbeddedNewChat, isRemoteScopedRoute, useLocalDesktopTransport]
  );
  // The new-chat desktop stage keeps its connection/loading surface at every width.
  // Compact employee previews belong to an existing conversation, not the empty stage.
  const shouldUseCompactStreamStage =
    Boolean(concreteRouteSessionId) &&
    shouldUseCompactStreamThumbnails({
      isCompactWindow: isCompactStreamViewport,
      hasExpandedLiveStream: Boolean(expandedLiveStream),
      hasLiveStream: Boolean(stableEmbeddedLiveStream),
    });
  const streamStagePrimaryStream =
    (isAppLikeLiveStream(expandedLiveStream) ? desktopLiveStream : expandedLiveStream) ??
    (shouldUseCompactStreamStage ? null : stableEmbeddedLiveStream);
  const streamStagePrimaryConfiguredStream =
    !shouldUseCompactStreamStage && !expandedLiveStream && !streamStagePrimaryStream
      ? (configuredDesktopStream ?? configuredFocusedStreams[0] ?? initialDesktopPlaceholderStream)
      : null;
  const hasPrimaryStreamStageSurface = Boolean(
    streamStagePrimaryStream || streamStagePrimaryConfiguredStream
  );
  const streamStagePrimaryLaunchState = streamStagePrimaryConfiguredStream
    ? (configuredStreamLaunchState[streamStagePrimaryConfiguredStream.id] ??
      (desktopStreamStartState === 'error' ? 'error' : 'starting'))
    : null;
  const isPrimaryStreamStageLoading = streamStagePrimaryLaunchState === 'starting';
  const streamStageStreams = React.useMemo(
    () =>
      expandedLiveStream
        ? [expandedLiveStream]
        : streamStagePrimaryStream
          ? [streamStagePrimaryStream]
          : [],
    [expandedLiveStream, streamStagePrimaryStream]
  );
  const configuredPreviewPlaceholderStreams = React.useMemo(() => {
    if (!hasConfiguredWorkspaceStreams || !attachmentSessionId || !employeeId) {
      return [];
    }
    const primaryConfiguredIds = new Set(configuredFocusedStreams.map(stream => stream.id));
    if (configuredDesktopStream) {
      primaryConfiguredIds.add(configuredDesktopStream.id);
    }
    const placeholders: LiveStream[] = [];
    for (const configuredStream of visibleConfiguredStreams) {
      if (primaryConfiguredIds.has(configuredStream.id)) {
        continue;
      }
      if (configuredStreamHasActiveLiveMatch(configuredStream, liveStreams)) {
        continue;
      }
      placeholders.push(
        buildConfiguredStreamPlaceholder(configuredStream, attachmentSessionId, employeeId, {
          status:
            configuredStreamLaunchState[configuredStream.id] === 'error' ? 'error' : 'running',
        })
      );
    }
    return placeholders;
  }, [
    employeeId,
    attachmentSessionId,
    configuredDesktopStream,
    configuredFocusedStreams,
    configuredStreamLaunchState,
    hasConfiguredWorkspaceStreams,
    liveStreams,
    visibleConfiguredStreams,
  ]);
  const streamStageAvailableStreams = React.useMemo(() => {
    const availableStreams = [...liveStreams, ...configuredPreviewPlaceholderStreams];
    if (liveStreams.length <= 1) {
      return [];
    }
    return availableStreams.filter(
      stream => !shouldHideLiveStreamFromNewChatStage(stream, hiddenConfiguredStreams)
    );
  }, [
    configuredPreviewPlaceholderStreams,
    hiddenConfiguredStreams,
    liveStreams,
    streamStagePrimaryStream,
  ]);
  React.useEffect(() => {
    debugNewChatStreams('primary-selection', {
      streamSessionId,
      preferredStreamSessionId,
      preservedStreamSessionId,
      focusedLiveStreamId,
      selectedLiveStreamId,
      focusedStream: summarizeNewChatStreamForDebug(focusedLiveStream),
      configuredPrimaryStream: summarizeNewChatStreamForDebug(configuredPrimaryLiveStream),
      desktopStream: summarizeNewChatStreamForDebug(desktopLiveStream),
      embeddedStream: summarizeNewChatStreamForDebug(embeddedLiveStream),
      expandedStream: summarizeNewChatStreamForDebug(expandedLiveStream),
      primaryStream: summarizeNewChatStreamForDebug(streamStagePrimaryStream),
      primaryConfiguredStreamId: streamStagePrimaryConfiguredStream?.id ?? null,
      primaryLaunchState: streamStagePrimaryLaunchState,
      hasConfiguredWorkspaceStreams,
      visibleConfiguredStreamIds: visibleConfiguredStreams.map(stream => stream.id),
      focusedConfiguredStreamIds: configuredFocusedStreams.map(stream => stream.id),
      streamStageStreamIds: streamStageStreams.map(stream => stream.streamId),
      configuredPreviewPlaceholderStreamIds: configuredPreviewPlaceholderStreams.map(
        stream => stream.streamId
      ),
      liveStreams: liveStreams.map(summarizeNewChatStreamForDebug),
    });
  }, [
    configuredPreviewPlaceholderStreams,
    configuredFocusedStreams,
    configuredPrimaryLiveStream,
    desktopLiveStream,
    embeddedLiveStream,
    expandedLiveStream,
    focusedLiveStream,
    focusedLiveStreamId,
    hasConfiguredWorkspaceStreams,
    liveStreams,
    preferredStreamSessionId,
    preservedStreamSessionId,
    selectedLiveStreamId,
    streamSessionId,
    streamStagePrimaryConfiguredStream,
    streamStagePrimaryLaunchState,
    streamStagePrimaryStream,
    streamStageStreams,
    visibleConfiguredStreams,
  ]);
  const automaticLiveStreamHydrationKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!streamSessionId || !hasConfiguredWorkspaceStreams || !stableSessionLaunchEmployeeId) {
      return;
    }
    const hydrationKey = `${streamSessionId}:${stableSessionLaunchEmployeeId}`;
    if (automaticLiveStreamHydrationKeyRef.current === hydrationKey) {
      return;
    }
    automaticLiveStreamHydrationKeyRef.current = hydrationKey;
    forceHydrateLiveStreams(streamSessionId, stableSessionLaunchEmployeeId);
  }, [
    forceHydrateLiveStreams,
    hasConfiguredWorkspaceStreams,
    stableSessionLaunchEmployeeId,
    streamSessionId,
  ]);
  React.useEffect(() => {
    if (!hasConfiguredWorkspaceStreams || liveStreams.length === 0) {
      return;
    }
    const updates: Array<{
      sessionId: string;
      stream: LiveStream;
      employeeId?: string | null;
    }> = [];
    for (const configuredStream of visibleConfiguredStreams) {
      const match = getBestConfiguredLiveStreamMatch(configuredStream, liveStreams);
      if (!match) {
        continue;
      }
      const targetSessionId =
        match.sessionId || streamSessionId || preservedStreamSessionId || activeRouteSessionId;
      if (!targetSessionId) {
        continue;
      }
      const label = getConfiguredStreamLabel(configuredStream);
      const alias = getConfiguredStreamAlias(configuredStream);
      const configuredKind = getConfiguredStreamKind(configuredStream);
      const hasExpectedDisplayName = match.displayName === label;
      const hasExpectedAlias = match.alias === alias;
      const needsBrowserUrl =
        configuredKind === 'browser' &&
        Boolean(getConfiguredStreamUrl(configuredStream)) &&
        (!(match as LiveStream & { url?: unknown }).url ||
          !(match as LiveStream & { tabUrl?: unknown }).tabUrl);
      const needsAppLabel =
        (configuredKind === 'browser' || configuredKind === 'app') &&
        (match.appName !== label || match.windowName !== label);
      if (hasExpectedDisplayName && hasExpectedAlias && !needsBrowserUrl && !needsAppLabel) {
        continue;
      }
      const repairKey = [
        targetSessionId,
        match.streamId,
        configuredStream.id,
        match.displayName ?? '',
        match.alias ?? '',
        match.appName ?? '',
        match.windowName ?? '',
        (match as LiveStream & { url?: unknown }).url ?? '',
        (match as LiveStream & { tabUrl?: unknown }).tabUrl ?? '',
      ].join('\u001f');
      if (configuredStreamMetadataRepairKeysRef.current.has(repairKey)) {
        continue;
      }
      const targetEmployeeId =
        match.employeeId || routeChatEmployeeId || sessionLaunchEmployeeId || employeeId || undefined;
      configuredStreamMetadataRepairKeysRef.current.add(repairKey);
      updates.push({
        sessionId: targetSessionId,
        employeeId: targetEmployeeId,
        stream: mergeConfiguredStreamMetadata(
          match,
          configuredStream,
          targetSessionId,
          targetEmployeeId
        ),
      });
    }
    if (updates.length === 0) {
      return;
    }
    const store = useLiveStreamStore.getState();
    for (const update of updates) {
      store.updateStream(update.sessionId, update.stream, update.employeeId ?? undefined);
    }
  }, [
    activeRouteSessionId,
    employeeId,
    hasConfiguredWorkspaceStreams,
    liveStreams,
    preservedStreamSessionId,
    routeChatEmployeeId,
    sessionLaunchEmployeeId,
    streamSessionId,
    visibleConfiguredStreams,
  ]);
  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    (window as any).__AGLIT_NEW_CHAT_STREAM_DEBUG__ = {
      selectedWorkspaceId: selectedWorkspace.id,
      selectedWorkspaceLabel: selectedWorkspace.label,
      hasRuntimeConfig: Boolean(selectedWorkspace.runtimeConfig),
      startStreamCount: selectedWorkspace.runtimeConfig?.startStreams?.length ?? 0,
      visibleConfiguredStreamIds: visibleConfiguredStreams.map(stream => stream.id),
      focusedConfiguredStreamIds: configuredFocusedStreams.map(stream => stream.id),
      primaryStreamId: streamStagePrimaryStream?.streamId ?? null,
      streamSessionId,
      liveStreamIds: liveStreams.map(stream => stream.streamId),
      updatedAt: Date.now(),
    };
    return () => {
      const current = (window as any).__AGLIT_NEW_CHAT_STREAM_DEBUG__;
      if (current?.selectedWorkspaceId === selectedWorkspace.id) {
        delete (window as any).__AGLIT_NEW_CHAT_STREAM_DEBUG__;
      }
    };
  }, [
    configuredFocusedStreams,
    liveStreams,
    selectedWorkspace.id,
    selectedWorkspace.label,
    selectedWorkspace.runtimeConfig,
    streamSessionId,
    streamStagePrimaryStream,
    visibleConfiguredStreams,
  ]);
  const handleToggleLiveStreamFullscreen = React.useCallback(
    (streamId: string) => {
      if (fullscreenLiveStreamId !== streamId && openNativeMobileDesktop(liveStreams.find(stream => stream.streamId === streamId))) return;
      if (
        fullscreenLiveStreamId === streamId &&
        ((isCompactStreamViewport && concreteRouteSessionId) || isMobileNativeRuntimeView())
      ) {
        setParticipantDesktopOpenScope(null);
        setFocusedLiveStreamId(null);
        if (isMobileNativeRuntimeView()) setVmDisplayVisible?.(false);
      }
      setFullscreenLiveStreamId(current => (current === streamId ? null : streamId));
    },
    [fullscreenLiveStreamId, isCompactStreamViewport, concreteRouteSessionId, liveStreams, setVmDisplayVisible]
  );
  const handleCloseEmbeddedLiveStream = React.useCallback(() => {
    setFocusedLiveStreamId(null);
    setFullscreenLiveStreamId(null);
  }, []);
  React.useEffect(() => {
    const returnToChat = () => {
      if (!isMobileNativeRuntimeView()) return;
      setParticipantDesktopOpenScope(null);
      handleCloseEmbeddedLiveStream();
      setVmDisplayVisible?.(false);
    };
    window.addEventListener('aglit:native-desktop-return-to-chat', returnToChat);
    return () => window.removeEventListener('aglit:native-desktop-return-to-chat', returnToChat);
  }, [handleCloseEmbeddedLiveStream, setVmDisplayVisible]);
  React.useEffect(() => {
    if (!vmDisplayVisible) {
      setParticipantDesktopOpenScope(null);
      if (focusedLiveStream && isVisualLiveStream(focusedLiveStream)) handleCloseEmbeddedLiveStream();
    }
  }, [vmDisplayVisible, focusedLiveStream, handleCloseEmbeddedLiveStream]);
  const workspaceDeviceLabels = React.useMemo(
    () =>
      Object.fromEntries(
        [
          ...remoteHeaderWorkspaces,
          ...(remoteHeaderWorkspaces.some(workspace => workspace.id === selectedWorkspace.id)
            ? []
            : [selectedWorkspace]),
        ].map(workspace => [
          workspace.id,
          stripTrailingWorkspaceSuffix(workspace.primaryAssistantName) || workspace.label,
        ])
      ),
    [remoteHeaderWorkspaces, selectedWorkspace]
  );
  const fallbackHeaderDeviceId = React.useMemo(
    () => effectiveRemoteDeviceId || `agent:${employeeId}`,
    [employeeId, remoteHeaderSelectedDeviceId, remoteScopeDeviceId, routeDeviceId]
  );
  const headerSelectorDevices = React.useMemo<RemoteHeaderDeviceOption[]>(() => {
    if (!nativeAgent && remoteHeaderDevices.length > 0) {
      return [...remoteHeaderDevices];
    }
    return [
      {
        deviceId: fallbackHeaderDeviceId,
        deviceName: agentDisplayName,
        platform: nativeAgent && window.electronAPI?.platform === 'win32' ? 'win' : nativeAgent && window.electronAPI?.platform === 'linux' ? 'linux' : 'mac',
        enabled: true,
        isHealthy: true,
        registrationType: 'managed',
        ...(nativeAgent ? {agentEmailBoxes: [{employeeId: nativeAgent.id}]} : {}),
      },
    ];
  }, [nativeAgent, agentDisplayName, fallbackHeaderDeviceId, remoteHeaderDevices]);
  const requestedHeaderRouteDeviceRefreshRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const normalizedRouteDeviceId = routeDeviceId?.trim() || null;
    if (
      !isDocumentVisible ||
      !isRemoteScopedPage ||
      !normalizedRouteDeviceId ||
      !onRefreshRemoteHeaderDevices
    ) {
      return;
    }
    const routeDeviceIsCurrent =
      remoteHeaderSelectedDeviceId?.trim() === normalizedRouteDeviceId &&
      remoteHeaderDevices.some(device => device.deviceId === normalizedRouteDeviceId);
    if (routeDeviceIsCurrent) {
      if (requestedHeaderRouteDeviceRefreshRef.current === normalizedRouteDeviceId) {
        requestedHeaderRouteDeviceRefreshRef.current = null;
      }
      return;
    }
    if (requestedHeaderRouteDeviceRefreshRef.current === normalizedRouteDeviceId) {
      return;
    }
    requestedHeaderRouteDeviceRefreshRef.current = normalizedRouteDeviceId;
    void Promise.resolve(onRefreshRemoteHeaderDevices()).catch(() => {
      if (requestedHeaderRouteDeviceRefreshRef.current === normalizedRouteDeviceId) {
        requestedHeaderRouteDeviceRefreshRef.current = null;
      }
    });
  }, [
    isDocumentVisible,
    isRemoteScopedPage,
    onRefreshRemoteHeaderDevices,
    remoteHeaderDevices,
    remoteHeaderSelectedDeviceId,
    routeDeviceId,
  ]);
  const headerSelectorWorkspaces = React.useMemo(() => {
    const baseWorkspaces =
      allHeaderWorkspaces.length > 0 ? allHeaderWorkspaces : remoteHeaderWorkspaces;
    const byId = new Map<string, (typeof baseWorkspaces)[number]>();
    baseWorkspaces.forEach(workspace => byId.set(workspace.id, workspace));
    if (!byId.has(selectedWorkspace.id)) {
      byId.set(selectedWorkspace.id, selectedWorkspace);
    }
    return Array.from(byId.values());
  }, [allHeaderWorkspaces, remoteHeaderWorkspaces, selectedWorkspace]);
  const refreshHeaderWorkspaces = React.useCallback(async () => {
    await Promise.all([
      Promise.resolve(refreshWorkspaces()),
      Promise.resolve(refreshAllHeaderWorkspaces()),
    ]);
  }, [refreshAllHeaderWorkspaces, refreshWorkspaces]);
  React.useEffect(() => {
    if (!isDocumentVisible || !isRemoteScopedPage) {
      return;
    }
    if (allHeaderWorkspaces.length > remoteHeaderWorkspaces.length) {
      return;
    }
    void refreshAllHeaderWorkspaces();
  }, [
    allHeaderWorkspaces.length,
    isDocumentVisible,
    isRemoteScopedPage,
    refreshAllHeaderWorkspaces,
    remoteHeaderWorkspaces.length,
  ]);
  const workspaceDeviceDescriptions = React.useMemo(
    () => ({
      ...Object.fromEntries(
        headerSelectorWorkspaces.map(workspace => [
          workspace.id,
          workspace.primaryAssistantShortDescription?.trim() || '',
        ])
      ),
      [selectedWorkspace.id]: agentDescription,
    }),
    [agentDescription, headerSelectorWorkspaces, selectedWorkspace.id]
  );
  const workspaceDeviceEmails = React.useMemo(
    () =>
      emailTriggerMailboxes[0]
        ? {
            [selectedWorkspace.id]: emailTriggerMailboxes[0],
          }
        : {},
    [emailTriggerMailboxes, selectedWorkspace.id]
  );
  const headerSelectorSelectedDeviceId =
    nativeAgent ? fallbackHeaderDeviceId :
    routeDeviceId?.trim() ||
    remoteHeaderSelectedDeviceId?.trim() ||
    remoteScopeDeviceId?.trim() ||
    headerSelectorDevices[0]?.deviceId ||
    fallbackHeaderDeviceId;
  // Native SDK authorization already binds the original guest. Header fallback IDs
  // identify display options only and must never become remote transport scopes.
  const runtimeDeviceId = useLocalDesktopTransport ? undefined : headerSelectorSelectedDeviceId;
  const selectedEmployeeDisplayName =
    headerSelectorDevices
      .find(device => device.deviceId === headerSelectorSelectedDeviceId)
      ?.deviceName?.trim() || agentDisplayName;
  const devicePreviewSrcs = React.useMemo(
    () =>
      Object.fromEntries(
        headerSelectorDevices
          .map(device => {
            const previewUrl =
              typeof device.lastDesktopFrameUrl === 'string'
                ? device.lastDesktopFrameUrl.trim()
                : '';
            return previewUrl ? [device.deviceId, previewUrl] : null;
          })
          .filter((entry): entry is [string, string] => entry !== null)
      ),
    [headerSelectorDevices]
  );
  const navigateHeaderSelectorDevice = React.useCallback(
    (
      deviceId: string,
      options?: { routeManagedByBootstrap?: boolean }
    ) => {
      const normalizedDeviceId = deviceId.trim();
      if (!normalizedDeviceId) {
        return;
      }
      const currentDeviceId = effectiveRemoteDeviceId?.trim() || null;
      const isEmployeeSwap = currentDeviceId && currentDeviceId !== normalizedDeviceId;
      const openSessionId = concreteRouteSessionId?.trim() || null;
      if (isEmployeeSwap && openSessionId) {
        const conversationRecord = selectEmployeeConversation(
          useSessionConversationStore.getState().conversations,
          openSessionId,
          { deviceId: currentDeviceId, }
        );
        // The transcript cache can be evicted while a concrete chat remains open.
        // Its creation binding or explicit route agent still identifies that chat.
        const stashEmployeeId = resolveOpenChatStashEmployeeId({
          conversationEmployeeId: conversationRecord?.employeeId,
          createdSessionEmployeeId: createdSessionEmployeeIdsRef.current[openSessionId],
          explicitRouteEmployeeId: routeRequestedChatEmployeeId,
        });
        const taskId = resolveSessionTaskId(conversationRecord) || null;
        const title = resolveMiniChatTitle(
          conversationRecord?.title,
          conversationRecord?.sessionContext,
          { taskId }
        );
        if (stashEmployeeId)
          openMiniChat({
            sessionId: openSessionId,
            employeeId: stashEmployeeId,
            title: title.title,
            hasExplicitTitle: title.hasExplicitTitle,
            participants: [
              {
                id: stashEmployeeId,
                name: conversationRecord?.agentName?.trim() || 'Assistant',
              },
            ],
            taskId,
            deviceId: currentDeviceId,
            returnView: 'new-chat',
          });
      }
      if (options?.routeManagedByBootstrap) {
        return;
      }
      pushRemoteRoute({
        deviceId: normalizedDeviceId,
        view: 'new-chat',
        sessionId: null,
        mode: 'text',
        employeeId: null,
        sessionInitEmployeeId: null,
      });
      setCurrentView('new-chat');
    },
    [
      employeeId,
      concreteRouteSessionId,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      openMiniChat,
      pushRemoteRoute,
      routeChatEmployeeId,
      routeRequestedChatEmployeeId,
      selectedAssistant?.name,
      sessionLaunchEmployeeId,
      setCurrentView,
    ]
  );
  const fallbackRemoteWorkspaceId = React.useMemo(
    () =>
      headerSelectorWorkspaces.find(
        workspace =>
          !isDefaultWorkspace(workspace) && workspace.id === selectedRemoteHeaderWorkspaceId
      )?.id ??
      headerSelectorWorkspaces.find(workspace => !isDefaultWorkspace(workspace))?.id ??
      null,
    [headerSelectorWorkspaces, selectedRemoteHeaderWorkspaceId]
  );
  const headerSelectorOptionsPending =
    isRemoteScopedPage &&
    allHeaderWorkspaces.length <= remoteHeaderWorkspaces.length &&
    (refreshingAllHeaderWorkspaces || allHeaderWorkspaces.length === 0);
  const embeddedStreamWorkspaceId =
    effectiveRemoteWorkspaceTaskScopeId || forcedReferenceId || fallbackRemoteWorkspaceId;
  const newChatHref = React.useMemo(() => {
    if (typeof window === 'undefined') {
      return '#';
    }
    const url = new URL(window.location.href);
    const deviceId = nativeAgent ? '' : effectiveRemoteDeviceId || '';
    if (nativeAgent) {
      url.pathname = '/';
    } else if (deviceId && embeddedStreamWorkspaceId) {
      url.pathname = buildRemoteAccessViewPath(deviceId, {
        page: 'new-chat',
        sessionId: null,
      });
    } else if (deviceId) {
      url.pathname = buildRemoteBrowserRoutePath('deviceChat', { deviceId: deviceId });
    }
    for (const key of [
      'sessionId',
      'session',
      'sessionOwnerToken',
      'auditToken',
      'scenarioId',
      'scenario',
      'sceenario',
      'examplePhraseFilter',
      'cacheBust',
      'remoteLaunched',
    ]) {
      url.searchParams.delete(key);
    }
    url.searchParams.delete('mode');
    return `${url.pathname}${url.search}${url.hash}`;
  }, [embeddedStreamWorkspaceId, nativeAgent, effectiveRemoteDeviceId, remoteHeaderSelectedDeviceId, remoteScopeDeviceId, routeDeviceId]);
  const taskChatReturn = useTaskChatReturnStore(state => state.context);
  const activeConversationEmployeeId = useSessionConversationStore(state =>
    activeRouteSessionId
      ? effectiveRemoteDeviceId && effectiveRemoteWorkspaceTaskScopeId
        ? selectEmployeeConversation(state.conversations, activeRouteSessionId, {
            deviceId: effectiveRemoteDeviceId,
          })?.employeeId
        : state.conversations[activeRouteSessionId]?.employeeId
      : undefined
  );
  const taskReturnScope = resolveTaskChatReturn(taskChatReturn, {
    deviceId: routeDeviceId,
    employeeId: normalizeSessionEmployeeId(activeConversationEmployeeId) ?? routeRequestedChatEmployeeId,
    sessionId: activeRouteSessionId,
  });
  const tasksHref = React.useMemo(() => {
    if (typeof window === 'undefined') {
      return '#';
    }
    const url = new URL(window.location.href);
    const deviceId = nativeAgent ? '' : taskReturnScope?.deviceId || effectiveRemoteDeviceId || '';
    if (deviceId) {
      url.pathname = buildRemoteAccessViewPath(deviceId, {
        page: 'tasks',
        sessionId: null,
      });
    } else {
      url.pathname = '/tasks';
    }
    for (const key of [
      'sessionId',
      'session',
      'sessionOwnerToken',
      'auditToken',
      'scenarioId',
      'scenario',
      'sceenario',
      'examplePhraseFilter',
      'cacheBust',
      'remoteLaunched',
      'mode',
      'view',
    ]) {
      url.searchParams.delete(key);
    }
    return `${url.pathname}${url.search}${url.hash}`;
  }, [embeddedStreamWorkspaceId, nativeAgent, effectiveRemoteDeviceId, taskReturnScope]);
  const openChatViewForSession = React.useCallback(
    (
      sessionId?: string,
      options?: { mode?: 'text' | 'voice'; forceInApp?: boolean; employeeId?: string }
    ) => {
      const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
      const mode = options?.mode === 'voice' ? 'voice' : 'text';
      const targetEmployeeId =
        typeof options?.employeeId === 'string' && options.employeeId.trim().length > 0
          ? options.employeeId.trim()
          : employeeId;
      const shouldUseRemoteRoute =
        isRemoteScopedLocation() ||
        (typeof window !== 'undefined' && matchRemoteRoute(window.location.pathname).matched);
      if (trimmedSessionId) {
        if (shouldUseRemoteRoute) {
          if (desktopLiveStream?.streamId) {
            setPreferredRemoteChatSurface(
              trimmedSessionId,
              isCompactStreamViewport ? null : 'desktop'
            );
            setPreferredRemoteChatDesktopSnapshot(trimmedSessionId, desktopLiveStream);
            const liveStreamSessionId = desktopLiveStream.sessionId?.trim();
            if (liveStreamSessionId && liveStreamSessionId !== trimmedSessionId) {
              setPreferredRemoteChatDesktopSnapshot(liveStreamSessionId, desktopLiveStream);
            }
            useLiveStreamStore.getState().ingestEvent(trimmedSessionId, {
              ...desktopLiveStream,
              sessionId: trimmedSessionId,
            });
          }
          console.log('[NewChatPage] openChatViewForSession:navigateRemoteScoped', {
            sessionId: trimmedSessionId,
            mode,
            targetEmployeeId,
            currentPath:
              typeof window !== 'undefined'
                ? window.location.pathname + window.location.search
                : '',
          });
          navigateToRemoteScopedChatSession(trimmedSessionId, {
            mode,
            employeeId: targetEmployeeId,
            deviceId: effectiveRemoteDeviceId,
          });
          setCurrentView('new-chat');
          return;
        }
        // Keep the mounted New Chat surface on the canonical route store.
        pushRemoteRoute({
          view: 'chat',
          sessionId: trimmedSessionId,
          mode,
          employeeId: targetEmployeeId,
          deviceId: useLocalDesktopTransport ? null : effectiveRemoteDeviceId,
        });
        setCurrentView('new-chat');
        return;
      }
      setCurrentView('chat');
    },
    [
      employeeId,

      desktopLiveStream,
      nativeAgent,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      isCompactStreamViewport,
      pushRemoteRoute,
      setCurrentView,
    ]
  );
  const shouldOpenNewChatAsMiniChat = React.useCallback(
    (): boolean => typeof window !== 'undefined' && isFloatingChatViewport(window),
    []
  );
  const resolveLaunchedAgentName = React.useCallback(
    (launchEmployeeId: string): string => {
      const normalizedEmployeeId = launchEmployeeId.trim();
      const resolvedAgent =
        workspaceAgents.find(candidate => candidate.id === normalizedEmployeeId) ??
        agents.find(candidate => candidate.id === normalizedEmployeeId);
      return (
        (normalizedEmployeeId === employeeId ? selectedEmployeeDisplayName.trim() : '') ||
        resolvedAgent?.name?.trim() ||
        'Assistant'
      );
    },
    [employeeId, agents, selectedEmployeeDisplayName, workspaceAgents]
  );
  const resolveLaunchedAgentExamplePhrases = React.useCallback(
    (launchEmployeeId: string): ExamplePhraseWithTags[] => {
      const normalizedEmployeeId = launchEmployeeId.trim();
      const resolvedAgent =
        workspaceAgents.find(candidate => candidate.id === normalizedEmployeeId) ??
        agents.find(candidate => candidate.id === normalizedEmployeeId);
      return normalizeExamplePhraseList(resolvedAgent?.examplePhrases);
    },
    [agents, workspaceAgents]
  );
  const openLaunchedTextChat = React.useCallback(
    (sessionId: string, launchEmployeeId: string) => {
      const trimmedSessionId = sessionId.trim();
      const trimmedEmployeeId = launchEmployeeId.trim() || employeeId;
      if (!trimmedSessionId) {
        return;
      }
      if (shouldOpenNewChatAsMiniChat()) {
        const launchStore = useRemoteNewChatLaunchStore.getState();
        if (!launchStore.peekLaunch(trimmedSessionId)) {
          // The runtime can briefly return 404 while a newly initialized session becomes
          // readable. Keep an explicit launch marker until authoritative hydration succeeds
          // so stale-shell cleanup cannot dismiss the new mini chat during that handoff.
          launchStore.setPendingLaunch({
            sessionId: trimmedSessionId,
            employeeId: trimmedEmployeeId,
            deviceId: effectiveRemoteDeviceId,
            accountScopeKey: useWebChatDockStore.getState().accountScopeKey,
            message: '',
            attachments: null,
            clientMessageId: null,
            dispatchState: 'dispatching',
            createdAt: Date.now(),
          });
        }
        openMiniChat({
          sessionId: trimmedSessionId,
          employeeId: trimmedEmployeeId,
          title: '',
          hasExplicitTitle: false,
          participants: [{ id: trimmedEmployeeId, name: resolveLaunchedAgentName(trimmedEmployeeId) }],
          examplePhrases: resolveLaunchedAgentExamplePhrases(trimmedEmployeeId),
          deviceId: effectiveRemoteDeviceId,
          returnView: 'new-chat',
        });
        return;
      }
      // Small remote viewports use the concrete session route so RemoteChatPage
      // owns hydration and the full-screen presentation. Wide viewports are
      // handled by the dock above, which hydrates the same canonical session
      // without replacing the new-chat page.
      openChatViewForSession(trimmedSessionId, {
        mode: 'text',
        employeeId: trimmedEmployeeId,
      });
    },
    [
      employeeId,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      openChatViewForSession,
      openMiniChat,
      resolveLaunchedAgentName,
      resolveLaunchedAgentExamplePhrases,
      shouldOpenNewChatAsMiniChat,
    ]
  );
  const handleRecentConversationClick = React.useCallback(
    (summary: P1ChatConversationSummary) => {
      const sessionId = summary.id?.trim();
      if (!sessionId) {
        return;
      }
      setChatsDrawerOpen(false);
      const resolvedEmployeeId = summary.employeeId?.trim() || employeeId;
      const context = summary.sessionContext as Record<string, unknown> | undefined;
      const recentDeviceId =
        typeof context?.deviceId === 'string' ? context.deviceId : effectiveRemoteDeviceId;
      if (typeof window !== 'undefined' && !isFloatingChatViewport(window)) {
        navigateToRemoteScopedChatSession(sessionId, {
          mode: 'text',
          employeeId: resolvedEmployeeId,
          deviceId: recentDeviceId,
          fullScreen: true,
        });
        setCurrentView('new-chat');
        return;
      }
      const participantName = summary.agentName?.trim() || 'Assistant';
      const taskId =
        resolveSessionTaskId({
          taskId: undefined,
          sessionContext: summary.sessionContext as SessionConversation['sessionContext'],
        }) || null;
      const nextTitle = resolveMiniChatTitle(summary.title, summary.sessionContext, { taskId });
      const nextChat: MiniChatDescriptor = {
        sessionId,
        employeeId: resolvedEmployeeId,
        title: nextTitle.title,
        hasExplicitTitle: nextTitle.hasExplicitTitle,
        participants: [{ id: resolvedEmployeeId, name: participantName }],
        taskId,
        deviceId: recentDeviceId,
        returnView: 'new-chat',
      };
      openWindowedChat(nextChat);
    },
    [
      employeeId,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      setCurrentView,
    ]
  );

  const ensureRemoteScopedSession = React.useCallback(async (): Promise<void> => {
    if (!isRemoteScopedLocation()) {
      return;
    }

    const waitForMobileRemoteRuntimeUpdate = (timeoutMs = 1800): Promise<void> => {
      if (typeof window === 'undefined') {
        return Promise.resolve();
      }
      return new Promise(resolve => {
        let settled = false;
        const finish = () => {
          if (settled) {
            return;
          }
          settled = true;
          window.removeEventListener('aglitMobileBridgeRuntimeUpdated', finish);
          window.clearTimeout(timeoutId);
          resolve();
        };
        const timeoutId = window.setTimeout(finish, timeoutMs);
        window.addEventListener('aglitMobileBridgeRuntimeUpdated', finish, { once: true });
      });
    };

    const ensureRemoteScopedEncryptionReady = async (stage: string): Promise<void> => {
      let encryptionStatus = await runtimeAPI.ensureRemoteSessionEncryptionReady({
        source: `new-chat:${stage}`,
      });
      if (!encryptionStatus.ready && hasMobileRemoteAuthMaterial(routeDeviceId)) {
        await waitForMobileRemoteRuntimeUpdate();
        encryptionStatus = await runtimeAPI.ensureRemoteSessionEncryptionReady({
          source: `new-chat:${stage}:retry`,
        });
      }
      if (!encryptionStatus.ready) {
        console.warn('[NewChatPage] remote encryption not ready', {
          stage,
          reason: encryptionStatus.reason ?? null,
          e2eEnabled: encryptionStatus.e2eEnabled,
          hasSessionToken: Boolean(getRemoteSessionToken()?.trim()),
          hasSessionId: Boolean(getRemoteSessionId()?.trim()),
        });
        throw new Error(
          encryptionStatus.reason === 'client_key_mismatch'
            ? 'Remote chat encryption keys need to be re-verified.'
            : 'Remote chat encryption is not ready.'
        );
      }
    };

    const deviceId = getRemoteDeviceId();
    const existingSessionToken = getRemoteSessionToken()?.trim() || '';
    const existingSessionId = getRemoteSessionId()?.trim() || '';
    if (
      existingSessionToken.length > 0 &&
      existingSessionId.length > 0 &&
      hasMobileRemoteAuthMaterial(deviceId)
    ) {
      await ensureRemoteScopedEncryptionReady('reuse-mobile-bootstrap');
      console.log('[NewChatPage] ensureRemoteScopedSession:reuse-mobile-bootstrap', {
        hasSessionToken: true,
        hasSessionId: true,
        mobileAuthMaterial: true,
        authReady: isRemoteAccessAuthReady(),
      });
      return;
    }
    const [existingSigningKey, existingEncryptionKey] = await Promise.all([
      runtimeAPI.hasSecuritySigningKey().catch(() => false),
      runtimeAPI.hasSecurityEncryptionKey().catch(() => false),
    ]);
    const remoteScope = useRemoteScopeStore.getState();
    const account = getRemoteUserEmail()?.trim().toLowerCase();
    const verifiedSelectedScope = Boolean(deviceId && account &&
      remoteScope.deviceId === deviceId && remoteScope.activeContext?.deviceId === deviceId &&
      remoteScope.activeContext?.authenticatedEmail?.trim().toLowerCase() === account);
    if (
      existingSessionToken.length > 0 &&
      existingSessionId.length > 0 &&
      verifiedSelectedScope &&
      existingSigningKey &&
      existingEncryptionKey &&
      isRemoteAccessAuthReady()
    ) {
      await ensureRemoteScopedEncryptionReady('reuse');
      console.log('[NewChatPage] ensureRemoteScopedSession:reuse', {
        authReady: isRemoteAccessAuthReady(),
        hasSessionToken: existingSessionToken.length > 0,
        hasSessionId: existingSessionId.length > 0,
        hasSigningKey: existingSigningKey,
        hasEncryptionKey: existingEncryptionKey,
      });
      return;
    }

    const clientInstanceId = getRemoteSessionClientId();

    console.log('[NewChatPage] ensureRemoteScopedSession:authenticate:start', {
      deviceId: deviceId ?? null,
      hasExistingSessionToken: existingSessionToken.length > 0,
      hasExistingSessionId: existingSessionId.length > 0,
      hasExistingSigningKey: existingSigningKey,
      hasExistingEncryptionKey: existingEncryptionKey,
      authReady: isRemoteAccessAuthReady(),
    });
    const result = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
      clientInstanceId,
      logPrefix: '[NewChatPage]',
      request: async (authBody, { requestNonce }) => {
        const { ok, payload } = await authenticateRemoteSurface({
          deviceId,
          bootstrapNonce: requestNonce,
          headers: deviceId ? { 'X-Aglit-Device-Label': `remote-device:${deviceId}` } : undefined,
          body: {
            ...authBody,
            ...(deviceId ? { deviceId } : {}),
          },
        });
        if (!ok || !payload) {
          throw new Error(
            payload && typeof payload.message === 'string'
              ? payload.message
              : 'Failed to establish remote session.'
          );
        }
        return payload;
      },
    });
    if (!result?.bootstrap?.sessionId || !result.bootstrap.sessionToken) {
      throw new Error('Failed to establish remote session.');
    }
    await ensureRemoteScopedEncryptionReady('post-authenticate');
    const payload = result?.payload;
    const authenticatedEmail =
      typeof payload?.authenticatedEmail === 'string' ? payload.authenticatedEmail.trim() : '';
    console.log('[NewChatPage] ensureRemoteScopedSession:authenticate:done', {
      deviceId: deviceId ?? null,
    });

    if (authenticatedEmail) {
      setRemoteUserEmail(authenticatedEmail);
    }
  }, [effectiveRemoteWorkspaceTaskScopeId, isDefaultSelectedWorkspace, selectedWorkspace]);

  const createSession = React.useCallback(
    async (options?: {
      autoApproveTools?: boolean;
      provider?: 'codex' | 'claude' | 'gemini';
      focus?: boolean;
    }): Promise<string> => {
      writeDevNewChatDebug({
        stage: 'createSessionStart',
        options: options ?? null,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      if (isRemoteScopedLocation() && !isPrivateNativeRuntimeView()) {
        await ensureRemoteScopedSession();
      }
      const resolvedAutoApproveTools =
        typeof options?.autoApproveTools === 'boolean' ? options.autoApproveTools : false;
      const resolvedInitEmployeeId = workspaceLaunchEmployeeId || sessionLaunchEmployeeId;
      if (
        !resolvedInitEmployeeId ||
        (!isDefaultSelectedWorkspace && resolvedInitEmployeeId === ROOT_EMPLOYEE_ID && !endpointRootAssistantReady)
      ) {
        throw new Error('The workspace assistant is still loading. Please try again.');
      }
      console.log('[NewChatPage] initSession:start', JSON.stringify({
        employeeId: resolvedInitEmployeeId,
        deviceId: effectiveRemoteDeviceId,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      }));
      const initSessionParams = {
        employeeId: resolvedInitEmployeeId,
        userInitiated: true as const,
        autoApproveTools: resolvedAutoApproveTools,
        ...(selectedProjectDirectory ? { workingDirectory: selectedProjectDirectory } : {}),
        // Presentation belongs to the caller; initialization must not open a full-screen chat.
        focus: options?.focus ?? false,
        ...(options?.provider ? { provider: options.provider } : {}),
      };
      const result = await runtimeAPI.initSession(initSessionParams);
      console.log('[NewChatPage] initSession:result', {
        employeeId: resolvedInitEmployeeId,
        success: result.success,
        sessionId: result.sessionId,
        error: result.error,
        provider: result.provider,
        model: result.model,
        chatContext: runtimeAPI.getContext(),
      });
      writeDevNewChatDebug({
        stage: 'initSession',
        employeeId: resolvedInitEmployeeId,
        result,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      if (!result.success || !result.sessionId?.trim()) {
        throw new Error(result.error || 'Failed to initialize chat session');
      }
      const normalizedSessionId = result.sessionId.trim();
      createdSessionDirectoriesRef.current[normalizedSessionId] = selectedProjectDirectory;
      const resolvedSessionEmployeeId = normalizeSessionEmployeeId(result.employeeId) ?? resolvedInitEmployeeId;
      if (resolvedSessionEmployeeId) {
        createdSessionEmployeeIdsRef.current[normalizedSessionId] = resolvedSessionEmployeeId;
      }
      return normalizedSessionId;
    },
    [
      ensureRemoteScopedSession,
      endpointRootAssistantReady,
      effectiveRemoteWorkspaceTaskScopeId,
      isDefaultSelectedWorkspace,
      selectedWorkspace,
      selectedProjectDirectory,
      sessionLaunchEmployeeId,
      workspaceLaunchEmployeeId,
      writeDevNewChatDebug,
    ]
  );

  const buildAttachmentPayloadFromPending = React.useCallback(
    async (attachment: PendingAttachmentState): Promise<AttachmentPayload> => {
      const base64 = await useAttachmentStore.getState().readAttachmentAsBase64(attachment.file);
      const mimeType = attachment.mimeType || attachment.file.type || 'application/octet-stream';
      return {
        ...attachment,
        name: attachment.name || attachment.file.name || 'attachment',
        mimeType,
        size: attachment.size ?? attachment.file.size,
        base64,
        // The attachment store revokes previewUrl as soon as the composer clears. Keep the
        // optimistic timeline preview alive until the uploaded session asset replaces it.
        localUri: `data:${mimeType};base64,${base64}`,
      };
    },
    []
  );

  const ensureDraftSession = React.useCallback(async (): Promise<string | null> => {
    if (draftSessionId && createdSessionDirectoriesRef.current[draftSessionId] === selectedProjectDirectory) {
      return draftSessionId;
    }
    if (draftSessionPromiseRef.current && draftProjectDirectoryRef.current === selectedProjectDirectory) {
      return draftSessionPromiseRef.current;
    }

    draftProjectDirectoryRef.current = selectedProjectDirectory;
    const generation = draftAttachmentScopeRef.current.generation;
    const promise: Promise<string | null> = (async () => {
      setInitializingSession(true);
      try {
        const nextSessionId = await createSession();
        if (draftAttachmentScopeRef.current.generation !== generation || draftProjectDirectoryRef.current !== selectedProjectDirectory) return null;
        const attachmentStore = useAttachmentStore.getState();
        const sourceAttachmentKey = draftSessionId
          ? buildAttachmentStorageKey(draftSessionId, submissionAccount, effectiveRemoteDeviceId)
          : pendingDraftAttachmentKey;
        const pendingAttachmentState = attachmentStore.getPendingAttachments(sourceAttachmentKey);
        if (pendingAttachmentState.length > 0) {
          attachmentStore.transferPendingAttachments(
            sourceAttachmentKey,
            buildAttachmentStorageKey(nextSessionId, submissionAccount, effectiveRemoteDeviceId),
            pendingAttachmentState
          );
        }
        setDraftSessionId(nextSessionId);
        return nextSessionId;
      } catch (error) {
        if (draftAttachmentScopeRef.current.generation !== generation || draftProjectDirectoryRef.current !== selectedProjectDirectory) return null;
        console.error('[NewChatPage] Failed to create draft session:', error);
        showError('Failed to start a new chat session.');
        return null;
      } finally {
        if (draftAttachmentScopeRef.current.generation === generation && draftProjectDirectoryRef.current === selectedProjectDirectory) {
          setInitializingSession(false);
          draftSessionPromiseRef.current = null;
        }
      }
    })();

    draftSessionPromiseRef.current = promise;
    return promise;
  }, [createSession, draftSessionId, selectedProjectDirectory, showError, pendingDraftAttachmentKey, submissionAccount, effectiveRemoteDeviceId]);

  React.useEffect(() => {
    const shouldAutostartDesktopStream =
      isPrivateNativeRuntimeView() ||
      (isRemoteScopedLocation() && !isElectronDesktopContext()) ||
      (isElectronDesktopContext() && !isElectronDefaultStreamOnlySession(streamOnlySessionId));
    if (
      !canStartWorkspaceStreams ||
      !vmDisplayVisible ||
      (isRemoteScopedRoute && !deviceDesktopEmployeeId) ||
      !shouldAutostartDesktopStream ||
      (!isRemoteScopedLocation() && concreteRouteSessionId) ||
      !employeeId ||
      !remoteScopedChatAgentReady ||
      (isRemoteScopedRoute && (!remoteScopedAgentReady || !remoteScopedDesktopStreamAuthReady))
    ) {
      return;
    }
    const autostartDeviceId = useLocalDesktopTransport ? '' : effectiveRemoteDeviceId || '';
    const autostartEmployeeId = sessionLaunchEmployeeId || employeeId;
    const autostartKey = [
      autostartEmployeeId,
      autostartDeviceId || 'device',
      isRemoteScopedLocation()
        ? streamOnlySessionId || 'stream-only'
        : concreteRouteSessionId || 'draft',
    ].join(':');
    const autostartLeaseKey = getDesktopAutostartLeaseKey({
      employeeId: autostartEmployeeId,
      deviceId: autostartDeviceId,
    });
    const autostartLeaseOwnerId = desktopAutostartOwnerIdRef.current;
    if (desktopStreamAutostartSessionRef.current === autostartKey) {
      return;
    }
    if (!acquireDesktopAutostartLease(autostartLeaseKey, autostartLeaseOwnerId)) {
      debugNewChatStreams('desktop-autostart-lease-skipped', {
        autostartKey,
        autostartDeviceId,
      });
      if (desktopAutostartLeaseRetryTimerRef.current === null) {
        desktopAutostartLeaseRetryTimerRef.current = window.setTimeout(() => {
          desktopAutostartLeaseRetryTimerRef.current = null;
          setDesktopAutostartLeaseRetryVersion(version => version + 1);
        }, getDesktopAutostartLeaseRetryDelay(autostartLeaseKey));
      }
      return;
    }
    if (desktopAutostartLeaseRetryTimerRef.current !== null) {
      window.clearTimeout(desktopAutostartLeaseRetryTimerRef.current);
      desktopAutostartLeaseRetryTimerRef.current = null;
    }
    desktopStreamAutostartSessionRef.current = autostartKey;

    const scheduleFailureRetry = () => {
      const failureCount = (desktopAutostartFailureCountsRef.current.get(autostartKey) ?? 0) + 1;
      desktopAutostartFailureCountsRef.current.set(autostartKey, failureCount);
      const retryDelayMs = getDesktopAutostartFailureRetryDelay(failureCount);
      releaseDesktopAutostartLease(autostartLeaseKey, autostartLeaseOwnerId);
      if (document.visibilityState === 'hidden') {
        desktopStreamAutostartSessionRef.current = null;
        return;
      }
      // Keep the session guard set until the bounded retry timer fires. Clearing it in the
      // failure path lets normal stream/store rerenders immediately dispatch the same POST.
      if (desktopAutostartLeaseRetryTimerRef.current === null) {
        desktopAutostartLeaseRetryTimerRef.current = window.setTimeout(() => {
          desktopAutostartLeaseRetryTimerRef.current = null;
          if (desktopStreamAutostartSessionRef.current === autostartKey) {
            desktopStreamAutostartSessionRef.current = null;
          }
          setDesktopAutostartLeaseRetryVersion(version => version + 1);
        }, retryDelayMs);
      }
    };

    if (desktopStreamStartPromiseRef.current) {
      return;
    }

    const startPromise = (async (): Promise<DesktopStreamStartResult | null> => {
      setDesktopStreamStartState('starting');
      setDesktopStreamStartMessage(null);
      try {
        // Remote desktop transport is independent of chat creation. A failed
        // draft chat must never replace or disable the authorized stream input
        // scope while the visual stream remains connected.
        const sessionId = isRemoteScopedLocation()
          ? streamOnlySessionId
          : (concreteRouteSessionId ?? streamOnlySessionId);
        if (!sessionId) {
          if (!sessionId) {
            desktopStreamAutostartSessionRef.current = null;
          }
          releaseDesktopAutostartLease(autostartLeaseKey, autostartLeaseOwnerId);
          return null;
        }
        const targetEmployeeId = isRemoteScopedRoute
          ? deviceDesktopEmployeeId
          : getCreatedSessionEmployeeId(sessionId, sessionLaunchEmployeeId || employeeId) ||
            routeChatEmployeeId ||
            sessionLaunchEmployeeId ||
            employeeId;
        if (!targetEmployeeId) return null;
        markOptimisticRemoteSessionActive(sessionId, targetEmployeeId, agentDisplayName);
        const desktopStreamLabel = configuredDesktopStream
          ? getConfiguredStreamLabel(configuredDesktopStream)
          : 'Desktop';
        const desktopStreamAlias = configuredDesktopStream
          ? getConfiguredStreamAlias(configuredDesktopStream)
          : undefined;
        const optimisticStreamId = 'display-1';
        const optimisticNow = Date.now();
        useLiveStreamStore.getState().updateStream(
          sessionId,
          {
            streamId: optimisticStreamId,
            displayName: desktopStreamLabel,
            ...(desktopStreamAlias ? { alias: desktopStreamAlias } : {}),
            appId: WELL_KNOWN_APP_IDS.DESKTOP,
            appName: desktopStreamLabel,
            appIcon: null,
            windowId: 'display:1',
            windowName: desktopStreamLabel,
            displayId: 1,
            sessionId,
            employeeId: targetEmployeeId,
            timestamp: optimisticNow,
            createdAt: optimisticNow,
            updatedAt: optimisticNow,
            status: 'running',
            type: 'desktop',
          },
          targetEmployeeId
        );
        setPreservedStreamSessionId(sessionId);
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, optimisticStreamId));
        if (isRemoteScopedLocation()) {
          try {
            await runtimeAPI.checkAuth(sessionId);
          } catch (authError) {
            console.warn(
              '[NewChatPage] Failed to refresh public auth before stream start:',
              authError
            );
            if (!hasMobileRemoteAuthMaterial(autostartDeviceId || routeDeviceId)) {
              desktopStreamAutostartSessionRef.current = null;
              setDesktopStreamStartState('idle');
              setDesktopStreamStartMessage(null);
              releaseDesktopAutostartLease(autostartLeaseKey, autostartLeaseOwnerId);
              return null;
            }
          }
          requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, 'display-1'));
        }
        const result = await runtimeAPI.requestEndpoint(
          RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM,
          {
            input: {
              sessionId,
              displayId: 1,
              streamTransport: 'webrtc',
              reason: 'UI: Autostart new chat desktop stream',
              employeeId: targetEmployeeId,
              ...(autostartDeviceId ? { deviceId: autostartDeviceId } : {}),
            },
            query: {
              ...(autostartDeviceId ? { deviceId: autostartDeviceId } : {}),
            },
          }
        );
        if (!result?.success) {
          const errorMessage =
            typeof result?.error === 'string' && result.error.trim().length > 0
              ? result.error.trim()
              : 'Unable to start the desktop stream.';
          scheduleFailureRetry();
          if (isQuietDesktopStreamAutostartError(errorMessage)) {
            setDesktopStreamStartState('idle');
            setDesktopStreamStartMessage(null);
            return null;
          }
          setDesktopStreamStartState('error');
          setDesktopStreamStartMessage(errorMessage);
          return null;
        }
        const streamId =
          typeof result.streamId === 'string' && result.streamId.trim().length > 0
            ? result.streamId.trim()
            : 'display-1';
        const displayBounds = normalizeDesktopDisplayBounds(result.displayBounds);
        const seededFirstFramePath =
          typeof (result as { seededFirstFramePath?: unknown }).seededFirstFramePath === 'string'
            ? (result as { seededFirstFramePath: string }).seededFirstFramePath.trim() || null
            : null;
        const seededFirstFrameTimestamp =
          typeof (result as { seededFirstFrameTimestamp?: unknown }).seededFirstFrameTimestamp ===
            'number' &&
          Number.isFinite(
            (result as { seededFirstFrameTimestamp: number }).seededFirstFrameTimestamp
          )
            ? (result as { seededFirstFrameTimestamp: number }).seededFirstFrameTimestamp
            : Date.now();
        const now = Date.now();
        useLiveStreamStore.getState().updateStream(
          sessionId,
          {
            streamId,
            displayName: desktopStreamLabel,
            ...(desktopStreamAlias ? { alias: desktopStreamAlias } : {}),
            appId: WELL_KNOWN_APP_IDS.DESKTOP,
            appName: desktopStreamLabel,
            appIcon: null,
            windowId: 'display:1',
            windowName: desktopStreamLabel,
            displayId: 1,
            ...(displayBounds ? { displayBounds } : {}),
            sessionId,
            employeeId: targetEmployeeId,
            timestamp: now,
            createdAt: now,
            updatedAt: now,
            status: 'running',
            type: 'desktop',
            ...(seededFirstFramePath
              ? {
                  frames: [
                    {
                      type: 'visual',
                      path: seededFirstFramePath,
                      timestamp: seededFirstFrameTimestamp,
                    },
                  ],
                }
              : {}),
          },
          targetEmployeeId
        );
        await upsertLiveStreamMetadata({
          sessionId,
          employeeId: targetEmployeeId,
          streamId,
          displayName: desktopStreamLabel,
          alias: desktopStreamAlias,
          appId: WELL_KNOWN_APP_IDS.DESKTOP,
          appName: desktopStreamLabel,
          windowId: 'display:1',
          windowName: desktopStreamLabel,
          streamType: 'desktop',
          reason: 'UI: Persist desktop live stream metadata',
        });
        setPreservedStreamSessionId(sessionId);
        desktopAutostartFailureCountsRef.current.delete(autostartKey);
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, streamId));
        setDesktopStreamStartState('ready');
        setDesktopStreamStartMessage(null);
        return { sessionId, streamId };
      } catch (error) {
        console.warn('[NewChatPage] Failed to autostart desktop stream:', error);
        scheduleFailureRetry();
        if (isQuietDesktopStreamAutostartError(error)) {
          setDesktopStreamStartState('idle');
          setDesktopStreamStartMessage(null);
          return null;
        }
        setDesktopStreamStartState('error');
        setDesktopStreamStartMessage(getDesktopStreamStartErrorMessage(error));
        return null;
      }
    })();
    desktopStreamStartPromiseRef.current = startPromise;
    void startPromise.finally(() => {
      if (desktopStreamStartPromiseRef.current === startPromise) {
        desktopStreamStartPromiseRef.current = null;
      }
    });
  }, [
    activeRouteSessionId,
    employeeId,
    agentDisplayName,

    configuredDesktopStream,
    desktopAutostartLeaseRetryVersion,
    deviceDesktopEmployeeId,
    desktopLiveStream?.status,
    desktopLiveStream?.streamId,
    ensureDraftSession,
    ensureRemoteScopedSession,
    getCreatedSessionEmployeeId,
    isDefaultSelectedWorkspace,
    isElectronDefaultStreamOnlySession,
    canStartWorkspaceStreams,
    isRemoteScopedRoute,
    remoteScopedChatAgentReady,
    remoteScopedAgentReady,
    remoteScopedDesktopStreamAuthReady,
    nativeAgent,
    useLocalDesktopTransport,
    effectiveRemoteDeviceId,
    effectiveRemoteWorkspaceTaskScopeId,
    routeChatEmployeeId,
    selectedWorkspace.id,
    sessionLaunchEmployeeId,
    streamOnlySessionId,
    concreteRouteSessionId,
    vmDisplayVisible,
  ]);

  const handleFocusedDesktopAction = React.useCallback(
    async (options?: {
      focusStream?: boolean;
      suppressErrorToast?: boolean;
    }): Promise<DesktopStreamStartResult | null> => {
      const shouldFocusStream = options?.focusStream !== false;
      const shouldSuppressErrorToast = options?.suppressErrorToast === true;
      const existingDesktopStream =
        desktopLiveStream?.status === 'running' ? desktopLiveStream : null;
      const preferredDesktopSignalingSessionId = isRemoteScopedRoute ? streamOnlySessionId : null;
      if (existingDesktopStream?.streamId) {
        const sessionId =
          preferredDesktopSignalingSessionId ||
          existingDesktopStream.sessionId ||
          streamSessionId ||
          activeRouteSessionId ||
          draftSessionId ||
          preservedStreamSessionId ||
          streamOnlySessionId;
        if (shouldFocusStream && sessionId) {
          setFocusedLiveStreamId(existingDesktopStream.streamId);
          setSelectedLiveStream({ sessionId, streamId: existingDesktopStream.streamId });
        }
        return sessionId ? { sessionId, streamId: existingDesktopStream.streamId } : null;
      }
      const inFlightDesktopStart = desktopStreamStartPromiseRef.current;
      if (inFlightDesktopStart) {
        const result = await inFlightDesktopStart;
        if (shouldFocusStream && result?.sessionId && result.streamId) {
          setFocusedLiveStreamId(result.streamId);
          setSelectedLiveStream({ sessionId: result.sessionId, streamId: result.streamId });
        }
        return result;
      }

      const sessionId =
        preferredDesktopSignalingSessionId ??
        streamSessionId ??
        preservedStreamSessionId ??
        desktopLiveStream?.sessionId ??
        activeRouteSessionId ??
        draftSessionId ??
        (isRemoteScopedLocation() ? await ensureDraftSession() : null) ??
        streamOnlySessionId;
      if (!sessionId || !employeeId) {
        if (!shouldSuppressErrorToast) {
          showError('Unable to start the desktop stream.');
        }
        return null;
      }
      const targetEmployeeId = isRemoteScopedRoute
        ? deviceDesktopEmployeeId
        : getCreatedSessionEmployeeId(sessionId, sessionLaunchEmployeeId || employeeId) ||
          routeChatEmployeeId ||
          sessionLaunchEmployeeId ||
          employeeId;
      if (!targetEmployeeId) return null;
      const deviceId = nativeAgent ? null : effectiveRemoteDeviceId;
      const shouldUseAutostartLease =
        shouldSuppressErrorToast && (!concreteRouteSessionId || isRemoteScopedRoute);
      const autostartLeaseKey = shouldUseAutostartLease
        ? getDesktopAutostartLeaseKey({
            employeeId,
            deviceId: deviceId || '',
          })
        : null;
      const autostartLeaseOwnerId = desktopAutostartOwnerIdRef.current;
      if (
        autostartLeaseKey &&
        !acquireDesktopAutostartLease(autostartLeaseKey, autostartLeaseOwnerId)
      ) {
        debugNewChatStreams('focused-desktop-action-lease-skipped', {
          sessionId,
          deviceId: deviceId ?? null,
        });
        return null;
      }
      const startPromise = (async (): Promise<DesktopStreamStartResult | null> => {
        setDesktopStreamStartState('starting');
        setDesktopStreamStartMessage(null);
        const optimisticStreamId = 'display-1';
        const desktopStreamLabel = configuredDesktopStream
          ? getConfiguredStreamLabel(configuredDesktopStream)
          : 'Desktop';
        const desktopStreamAlias = configuredDesktopStream
          ? getConfiguredStreamAlias(configuredDesktopStream)
          : undefined;
        const shouldMountOptimisticMobileDesktopStream = isRemoteScopedRoute && detectMobileEmbed();
        if (shouldMountOptimisticMobileDesktopStream) {
          const now = Date.now();
          useLiveStreamStore.getState().updateStream(
            sessionId,
            {
              streamId: optimisticStreamId,
              displayName: desktopStreamLabel,
              ...(desktopStreamAlias ? { alias: desktopStreamAlias } : {}),
              appId: WELL_KNOWN_APP_IDS.DESKTOP,
              appName: desktopStreamLabel,
              appIcon: null,
              windowId: 'display:1',
              windowName: desktopStreamLabel,
              displayId: 1,
              sessionId,
              employeeId: targetEmployeeId,
              timestamp: now,
              createdAt: now,
              updatedAt: now,
              status: 'running',
              type: 'desktop',
            },
            targetEmployeeId
          );
          setPreservedStreamSessionId(sessionId);
          if (shouldFocusStream) {
            setFocusedLiveStreamId(optimisticStreamId);
            setSelectedLiveStream({ sessionId, streamId: optimisticStreamId });
          }
          requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, optimisticStreamId));
        }
        const result = await runtimeAPI.requestEndpoint(
          RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM,
          {
            input: {
              sessionId,
              displayId: 1,
              streamTransport: 'webrtc',
              reason: 'UI: Open desktop stream from focused stream action rail',
              employeeId: targetEmployeeId,
              ...(deviceId ? { deviceId } : {}),
            },
            query: {
              ...(deviceId ? { deviceId } : {}),
            },
          }
        );
        if (!result?.success) {
          throw new Error(
            typeof result?.error === 'string' && result.error.trim()
              ? result.error.trim()
              : 'Unable to start the desktop stream.'
          );
        }
        const streamId =
          typeof result.streamId === 'string' && result.streamId.trim()
            ? result.streamId.trim()
            : 'display-1';
        const displayBounds = normalizeDesktopDisplayBounds(result.displayBounds);
        const seededFirstFramePath =
          typeof (result as { seededFirstFramePath?: unknown }).seededFirstFramePath === 'string'
            ? (result as { seededFirstFramePath: string }).seededFirstFramePath.trim() || null
            : null;
        const seededFirstFrameTimestamp =
          typeof (result as { seededFirstFrameTimestamp?: unknown }).seededFirstFrameTimestamp ===
            'number' &&
          Number.isFinite(
            (result as { seededFirstFrameTimestamp: number }).seededFirstFrameTimestamp
          )
            ? (result as { seededFirstFrameTimestamp: number }).seededFirstFrameTimestamp
            : Date.now();
        const now = Date.now();
        useLiveStreamStore.getState().updateStream(
          sessionId,
          {
            streamId,
            displayName: desktopStreamLabel,
            ...(desktopStreamAlias ? { alias: desktopStreamAlias } : {}),
            appId: WELL_KNOWN_APP_IDS.DESKTOP,
            appName: desktopStreamLabel,
            appIcon: null,
            windowId: 'display:1',
            windowName: desktopStreamLabel,
            displayId: 1,
            ...(displayBounds ? { displayBounds } : {}),
            sessionId,
            employeeId: targetEmployeeId,
            timestamp: now,
            createdAt: now,
            updatedAt: now,
            status: 'running',
            type: 'desktop',
            ...(seededFirstFramePath
              ? {
                  frames: [
                    {
                      type: 'visual',
                      path: seededFirstFramePath,
                      timestamp: seededFirstFrameTimestamp,
                    },
                  ],
                }
              : {}),
          },
          targetEmployeeId
        );
        await upsertLiveStreamMetadata({
          sessionId,
          employeeId: targetEmployeeId,
          streamId,
          displayName: desktopStreamLabel,
          alias: desktopStreamAlias,
          appId: WELL_KNOWN_APP_IDS.DESKTOP,
          appName: desktopStreamLabel,
          windowId: 'display:1',
          windowName: desktopStreamLabel,
          streamType: 'desktop',
          reason: 'UI: Persist desktop live stream metadata',
        });
        setPreservedStreamSessionId(sessionId);
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, streamId));
        setDesktopStreamStartState('ready');
        setDesktopStreamStartMessage(null);
        return { sessionId, streamId };
      })();
      desktopStreamStartPromiseRef.current = startPromise;
      try {
        const result = await startPromise;
        if (shouldFocusStream && result?.sessionId && result.streamId) {
          setFocusedLiveStreamId(result.streamId);
          setSelectedLiveStream({ sessionId: result.sessionId, streamId: result.streamId });
        }
        return result;
      } catch (error) {
        if (autostartLeaseKey) {
          releaseDesktopAutostartLease(autostartLeaseKey, autostartLeaseOwnerId);
        }
        setDesktopStreamStartState('error');
        setDesktopStreamStartMessage(
          error instanceof Error && error.message
            ? error.message
            : 'Unable to start the desktop stream.'
        );
        if (!shouldSuppressErrorToast) {
          showError(
            error instanceof Error && error.message
              ? error.message
              : 'Unable to start the desktop stream.'
          );
        }
        return null;
      } finally {
        if (desktopStreamStartPromiseRef.current === startPromise) {
          desktopStreamStartPromiseRef.current = null;
        }
      }
    },
    [
      activeRouteSessionId,
      employeeId,
      concreteRouteSessionId,
      configuredDesktopStream,
      desktopLiveStream,
      deviceDesktopEmployeeId,
      draftSessionId,
      ensureDraftSession,
      forceHydrateLiveStreams,
      getCreatedSessionEmployeeId,
      isDefaultSelectedWorkspace,
      preservedStreamSessionId,
      nativeAgent,
    useLocalDesktopTransport,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      isRemoteScopedRoute,
      routeChatEmployeeId,
      selectedWorkspace.id,
      setSelectedLiveStream,
      sessionLaunchEmployeeId,
      showError,
      streamSessionId,
      streamOnlySessionId,
    ]
  );

  const handleOpenComputerFromStreamStage = React.useCallback(() => {
    void handleFocusedDesktopAction();
  }, [handleFocusedDesktopAction]);

  const focusedDesktopAutostartKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (
      !canStartWorkspaceStreams ||
      !isRemoteScopedRoute ||
      isElectronDesktopContext() ||
      !remoteScopedAgentReady ||
      !remoteScopedDesktopStreamAuthReady ||
      desktopLiveStream?.status === 'running' ||
      desktopStreamStartPromiseRef.current
    ) {
      return;
    }
    const deviceId = effectiveRemoteDeviceId;
    const autostartKey = [
      employeeId || 'agent',
      deviceId || 'device',
      streamOnlySessionId || 'stream-only',
    ].join(':');
    if (focusedDesktopAutostartKeyRef.current === autostartKey) {
      return;
    }
    focusedDesktopAutostartKeyRef.current = autostartKey;
    void handleFocusedDesktopAction({
      focusStream: false,
      suppressErrorToast: true,
    }).then(result => {
      if (!result) {
        focusedDesktopAutostartKeyRef.current = null;
      }
    });
  }, [
    employeeId,
    concreteRouteSessionId,
    desktopLiveStream?.status,
    handleFocusedDesktopAction,
    isDefaultSelectedWorkspace,
    canStartWorkspaceStreams,
    isRemoteScopedRoute,
    remoteHeaderSelectedDeviceId,
    remoteScopeDeviceId,
    remoteScopedAgentReady,
    remoteScopedDesktopStreamAuthReady,
    effectiveRemoteWorkspaceTaskScopeId,
    routeDeviceId,
    selectedWorkspace.id,
    streamOnlySessionId,
  ]);

  const mobileDesktopPlaceholderRetryKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (
      !canStartWorkspaceStreams ||
      !isRemoteScopedRoute ||
      !detectMobileEmbed() ||
      isElectronDesktopContext() ||
      !employeeId ||
      !remoteScopedAgentReady ||
      desktopLiveStream?.status === 'running' ||
      embeddedLiveStream?.streamId ||
      desktopStreamStartPromiseRef.current
    ) {
      return;
    }
    const configuredStream = streamStagePrimaryConfiguredStream;
    if (!configuredStream || configuredStream.type !== 'desktop') {
      return;
    }
    const deviceId = effectiveRemoteDeviceId;
    const retryKey = [
      employeeId,
      deviceId || 'device',
      concreteRouteSessionId || draftSessionId || streamOnlySessionId || 'draft',
      desktopStreamStartState,
    ].join(':');
    if (mobileDesktopPlaceholderRetryKeyRef.current === retryKey) {
      return;
    }
    const timeout = window.setTimeout(() => {
      if (desktopStreamStartPromiseRef.current || desktopLiveStream?.status === 'running') {
        return;
      }
      mobileDesktopPlaceholderRetryKeyRef.current = retryKey;
      void handleFocusedDesktopAction({
        focusStream: true,
        suppressErrorToast: true,
      }).then(result => {
        if (!result) {
          mobileDesktopPlaceholderRetryKeyRef.current = null;
        }
      });
    }, 3_500);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [
    employeeId,
    concreteRouteSessionId,
    desktopLiveStream?.status,
    desktopStreamStartState,
    draftSessionId,
    effectiveRemoteWorkspaceTaskScopeId,
    embeddedLiveStream?.streamId,
    handleFocusedDesktopAction,
    isDefaultSelectedWorkspace,
    canStartWorkspaceStreams,
    isRemoteScopedRoute,
    remoteHeaderSelectedDeviceId,
    remoteScopeDeviceId,
    remoteScopedAgentReady,
    routeDeviceId,
    selectedWorkspace.id,
    streamOnlySessionId,
    streamStagePrimaryConfiguredStream,
  ]);

  const handleConfiguredStreamAction = React.useCallback(
    async (
      stream: WorkspaceConfiguredStream,
      options?: {
        focusStream?: boolean;
        runStartScript?: boolean;
        openVisualSurface?: boolean;
        suppressErrorToast?: boolean;
      }
    ) => {
      const shouldFocusStream = options?.focusStream !== false;
      const shouldRunStartScript = options?.runStartScript !== false;
      const shouldOpenVisualSurface = options?.openVisualSurface !== false;
      const existingMatch = getBestConfiguredLiveStreamMatch(stream, liveStreams);
      const existingMatchIsActive =
        existingMatch && configuredStreamHasActiveLiveMatch(stream, [existingMatch]);
      if (existingMatch?.streamId && existingMatchIsActive) {
        if (shouldFocusStream) {
          handleSelectLiveStreamTile(existingMatch.streamId);
        }
        return true;
      }

      const streamKind = getConfiguredStreamKind(stream);
      if (streamKind === 'desktop') {
        const result = await handleFocusedDesktopAction({
          focusStream: shouldFocusStream,
          suppressErrorToast: options?.suppressErrorToast === true,
        });
        return Boolean(result);
      }

      const sessionId = activeRouteSessionId ?? (await ensureDraftSession());
      if (!sessionId || !employeeId) {
        console.warn('[NewChatPage] Unable to start configured workspace stream without session.', {
          streamId: stream.id,
          streamName: getConfiguredStreamLabel(stream),
        });
        return false;
      }
      const targetEmployeeId =
        getCreatedSessionEmployeeId(sessionId, sessionLaunchEmployeeId || employeeId) ||
        routeChatEmployeeId ||
        sessionLaunchEmployeeId ||
        employeeId;
      const matchingHealthCheckScript =
        streamKind === 'browser' || streamKind === 'app'
          ? (Array.from(startScriptsById.values()).find(scriptCandidate => {
              const scriptHealthCheckUrl = getStartScriptHealthCheckUrl(scriptCandidate);
              if (!scriptHealthCheckUrl) {
                return false;
              }
              const streamRecord = stream as WorkspaceConfiguredStream & {
                healthCheckUrl?: unknown;
              };
              const streamHealthCheckUrl =
                typeof streamRecord.healthCheckUrl === 'string' &&
                streamRecord.healthCheckUrl.trim()
                  ? streamRecord.healthCheckUrl.trim()
                  : getConfiguredStreamUrl(stream);
              return Boolean(
                streamHealthCheckUrl &&
                urlsMatchForWorkspaceStream(scriptHealthCheckUrl, streamHealthCheckUrl)
              );
            }) ?? null)
          : null;
      const script = matchingHealthCheckScript
        ? matchingHealthCheckScript
        : isStartScriptObject(stream.startScript)
          ? stream.startScript
          : stream.startScriptId
            ? startScriptsById.get(stream.startScriptId.trim())
            : null;
      const command =
        (script && isStartScriptObject(script)
          ? script.command || script.macCommand || script.windowsCommand || script.linuxCommand
          : typeof stream.startScript === 'string'
            ? stream.startScript
            : '') || '';
      const cwd =
        (script && isStartScriptObject(script)
          ? script.cwd || script.macCwd || script.windowsCwd || script.linuxCwd
          : '') || undefined;
      const scriptTerminalWindowId =
        script && isStartScriptObject(script)
          ? script.ptyId || script.sourceProcessId || script.processId || script.id
          : '';
      const terminalWindowId =
        (streamKind === 'browser' || streamKind === 'app' ? scriptTerminalWindowId : '') ||
        stream.ptyId ||
        stream.sourceProcessId ||
        stream.processId ||
        stream.startScriptId ||
        scriptTerminalWindowId ||
        stream.id;
      const reason = `UI: Start workspace stream ${getConfiguredStreamLabel(stream)}`;
      const setLaunchState = (state: 'starting' | 'error' | null) => {
        setConfiguredStreamLaunchState(current => {
          const next = { ...current };
          if (state) {
            next[stream.id] = state;
          } else {
            delete next[stream.id];
          }
          return next;
        });
      };
      setLaunchState('starting');
      try {
        let terminalStreamId: string | null = null;
        let outputSessionId = sessionId;
        const ensureStartScriptTerminalRunning = async (): Promise<void> => {
          if (!command || !shouldRunStartScript) {
            return;
          }
          const openResult = await p1_terminalTools.terminal(
            {
              action: 'open',
              windowId: terminalWindowId,
              ...(cwd ? { workingDirectory: cwd, cwd } : {}),
            } as any,
            `${reason}: prepare existing start script terminal`,
            {
              employeeId: targetEmployeeId,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
            }
          );
          if (!openResult.success) {
            throw new Error(
              openResult.error || `Failed to open ${getConfiguredStreamLabel(stream)} start script.`
            );
          }
          const openPayload = getToolPayload(openResult);
          const preparedTerminalWindowId =
            (typeof openPayload.windowId === 'string' && openPayload.windowId.trim()) ||
            terminalWindowId;

          const viewResult = await p1_terminalTools.terminal(
            {
              action: 'view',
              windowId: preparedTerminalWindowId,
            } as any,
            `${reason}: inspect existing start script terminal`,
            {
              employeeId: targetEmployeeId,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
            }
          );
          const viewPayload = getToolPayload(viewResult);
          const isAlreadyRunning =
            viewResult.success &&
            (terminalPayloadIndicatesProcessRunning(viewPayload) ||
              terminalOutputSuggestsCommandIsRunning(viewPayload.output, command));
          if (isAlreadyRunning) {
            return;
          }

          const typeResult = await p1_terminalTools.terminal(
            {
              action: 'type',
              windowId: preparedTerminalWindowId,
              text: command,
              submit_command: true,
            } as any,
            `${reason}: run start script`,
            {
              employeeId: targetEmployeeId,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
            }
          );
          if (!typeResult.success) {
            if (isTerminalCommandBlockedError(typeResult.error)) {
              console.debug('[NewChatPage] Start script terminal already busy; continuing.', {
                streamId: stream.id,
                startScriptId: stream.startScriptId,
                terminalWindowId: preparedTerminalWindowId,
              });
              return;
            }
            throw new Error(
              typeResult.error || `Failed to run ${getConfiguredStreamLabel(stream)} start script.`
            );
          }
          await waitForConfiguredStreamAutostart(5000);
        };
        const isTerminalConfiguredStream =
          streamKind === 'terminal' || streamKind === 'terminal-log';
        if (isTerminalConfiguredStream) {
          const openResult = await p1_terminalTools.terminal(
            {
              action: 'open',
              windowId: terminalWindowId,
              ...(cwd ? { workingDirectory: cwd, cwd } : {}),
            } as any,
            reason,
            {
              employeeId: targetEmployeeId,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
            }
          );
          if (!openResult.success) {
            throw new Error(
              openResult.error || `Failed to open ${getConfiguredStreamLabel(stream)}.`
            );
          }
          const openPayload = getToolPayload(openResult);
          terminalStreamId =
            typeof openPayload.windowId === 'string' && openPayload.windowId.trim()
              ? openPayload.windowId.trim()
              : terminalWindowId;
          outputSessionId =
            typeof openPayload.sessionId === 'string' && openPayload.sessionId.trim()
              ? openPayload.sessionId.trim()
              : outputSessionId;
          setPreservedStreamSessionId(outputSessionId);

          const viewResult = await p1_terminalTools.terminal(
            {
              action: 'view',
              windowId: terminalStreamId,
            } as any,
            `${reason}: view existing output`,
            {
              employeeId: targetEmployeeId,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
            }
          );
          if (!viewResult.success) {
            throw new Error(
              viewResult.error || `Failed to view ${getConfiguredStreamLabel(stream)}.`
            );
          }
          const viewPayload = getToolPayload(viewResult);
          terminalStreamId =
            typeof viewPayload.windowId === 'string' && viewPayload.windowId.trim()
              ? viewPayload.windowId.trim()
              : terminalStreamId;
          outputSessionId =
            typeof viewPayload.sessionId === 'string' && viewPayload.sessionId.trim()
              ? viewPayload.sessionId.trim()
              : outputSessionId;
          setPreservedStreamSessionId(outputSessionId);
          useLiveStreamStore.getState().updateStream(
            outputSessionId,
            buildConfiguredStreamPlaceholder(stream, outputSessionId, targetEmployeeId, {
              streamId: terminalStreamId,
              windowId: terminalStreamId,
            }),
            targetEmployeeId
          );
          await upsertLiveStreamMetadata({
            sessionId: outputSessionId,
            employeeId: targetEmployeeId,
            streamId: terminalStreamId,
            displayName: getConfiguredStreamLabel(stream),
            alias: getConfiguredStreamAlias(stream),
            appId: WELL_KNOWN_APP_IDS.TERMINAL,
            appName: getConfiguredStreamLabel(stream),
            windowId: terminalStreamId,
            windowName: getConfiguredStreamLabel(stream),
            streamType: getConfiguredStreamType(stream) || 'terminal',
            reason: `${reason}: persist terminal stream metadata`,
          });

          if (command && shouldRunStartScript) {
            const isTerminalProcessRunning = terminalPayloadIndicatesProcessRunning(viewPayload);
            const shouldSkipAlreadyRunningCommand =
              isTerminalProcessRunning ||
              terminalOutputSuggestsCommandIsRunning(viewPayload.output, command);
            if (!shouldSkipAlreadyRunningCommand) {
              const typeResult = await p1_terminalTools.terminal(
                {
                  action: 'type',
                  windowId: terminalStreamId,
                  text: command,
                  submit_command: true,
                } as any,
                `${reason}: run start script`,
                {
                  employeeId: targetEmployeeId,
                  sessionId,
                  source: 'user',
                  userHidden: true,
                  userInitiated: true,
                }
              );
              if (!typeResult.success && !isTerminalCommandBlockedError(typeResult.error)) {
                throw new Error(
                  typeResult.error ||
                    `Failed to run ${getConfiguredStreamLabel(stream)} start script.`
                );
              }
            }
          }
        } else if (command && shouldRunStartScript) {
          await ensureStartScriptTerminalRunning();
        }

        if (!shouldOpenVisualSurface) {
          setLaunchState(null);
          forceHydrateLiveStreams(outputSessionId, targetEmployeeId);
          return true;
        }

        if (streamKind === 'browser') {
          const url = getConfiguredStreamUrl(stream);
          if (!url) {
            throw new Error(`${getConfiguredStreamLabel(stream)} does not have a URL.`);
          }
          let matchingBrowserTab: ReturnType<typeof getMatchingBrowserTabFromListPayload> = null;
          try {
            const browserProfileId = getConfiguredStreamBrowserProfileId(stream);
            const listTabsResult = await p1_browserTools.browser(
              {
                action: 'list_tabs',
                includeAllWindows: true,
                ...(browserProfileId ? { browserProfileId } : {}),
              } as any,
              `${reason}: find existing browser tab`,
              {
                employeeId: targetEmployeeId,
                sessionId,
                source: 'user',
                userHidden: true,
                userInitiated: true,
              }
            );
            if (listTabsResult.success) {
              matchingBrowserTab = getMatchingBrowserTabFromListPayload(
                getToolPayload(listTabsResult),
                url
              );
            }
          } catch (error) {
            console.debug('[NewChatPage] Unable to list browser tabs before stream autostart.', {
              streamId: stream.id,
              url,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          const tabIdToReuse = matchingBrowserTab?.tabId;
          const browserProfileId = getConfiguredStreamBrowserProfileId(stream);
          let viewPayload: Record<string, unknown> = {};
          let browserPayload: Record<string, unknown> = {};
          let navigatedTabId = matchingBrowserTab?.tabId || undefined;
          let navigatedWindowId = matchingBrowserTab?.windowId || undefined;
          const viewBrowserTab = async (viewReason: string): Promise<boolean> => {
            if (!navigatedTabId && !navigatedWindowId) {
              return false;
            }
            const viewResult = await p1_browserTools.browser(
              {
                action: 'view',
                ...(navigatedTabId ? { tabId: Number(navigatedTabId) } : {}),
                ...(navigatedWindowId ? { windowId: navigatedWindowId } : {}),
                browserType: 'chrome',
                ...(browserProfileId ? { browserProfileId } : {}),
              } as any,
              viewReason,
              {
                employeeId: targetEmployeeId,
                sessionId,
                source: 'user',
                userHidden: true,
                userInitiated: true,
              }
            );
            if (viewResult.success) {
              viewPayload = getToolPayload(viewResult);
              navigatedTabId =
                normalizeToolIdValue(viewPayload.tabId) || navigatedTabId || undefined;
              navigatedWindowId =
                normalizeToolIdValue(viewPayload.windowId) || navigatedWindowId || undefined;
              return true;
            }
            return false;
          };

          let reusedExistingTab = false;
          try {
            reusedExistingTab = await viewBrowserTab(
              `${reason}: reuse existing browser live stream`
            );
          } catch (error) {
            console.debug('[NewChatPage] Unable to reuse existing browser stream tab.', {
              streamId: stream.id,
              url,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          if (!reusedExistingTab) {
            const browserResult = await p1_browserTools.browser(
              {
                action: 'navigate',
                url,
                ...(tabIdToReuse ? { tabId: Number(tabIdToReuse) } : {}),
                browserType: 'chrome',
                ...(browserProfileId ? { browserProfileId } : {}),
                initiatedBy: 'user',
                openInBackground: true,
              } as any,
              reason,
              {
                employeeId: targetEmployeeId,
                sessionId,
                source: 'user',
                userHidden: true,
                userInitiated: true,
              }
            );
            if (!browserResult.success) {
              throw new Error(browserResult.error || `Failed to open ${url}.`);
            }
            browserPayload = getToolPayload(browserResult);
            navigatedTabId =
              normalizeToolIdValue(browserPayload.tabId) || matchingBrowserTab?.tabId || undefined;
            navigatedWindowId =
              normalizeToolIdValue(browserPayload.windowId) ||
              matchingBrowserTab?.windowId ||
              undefined;
            try {
              await viewBrowserTab(`${reason}: confirm browser live stream`);
            } catch (error) {
              console.debug('[NewChatPage] Unable to confirm browser stream after navigation.', {
                streamId: stream.id,
                url,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
          let streamId =
            normalizeToolIdValue(viewPayload.streamId) ||
            normalizeToolIdValue(browserPayload.streamId) ||
            undefined;
          if (!streamId) {
            forceHydrateLiveStreams(outputSessionId, targetEmployeeId);
            for (let attempt = 0; attempt < 5 && !streamId; attempt += 1) {
              await waitForConfiguredStreamAutostart(500);
              const hydratedStreams = useLiveStreamStore.getState().streams[outputSessionId] ?? {};
              const browserStoreMatch = Object.values(hydratedStreams).find(candidate => {
                if (
                  !candidate ||
                  isTerminalLiveStream(candidate) ||
                  isDesktopLiveStream(candidate)
                ) {
                  return false;
                }
                const candidateRecord = candidate as LiveStream & {
                  url?: unknown;
                  tabUrl?: unknown;
                };
                const candidateUrl =
                  typeof candidateRecord.url === 'string'
                    ? candidateRecord.url
                    : typeof candidateRecord.tabUrl === 'string'
                      ? candidateRecord.tabUrl
                      : '';
                return candidateUrl && urlsMatchForWorkspaceStream(candidateUrl, url);
              });
              streamId = normalizeToolIdValue(browserStoreMatch?.streamId) || undefined;
            }
          }
          if (!streamId) {
            return false;
          }
          outputSessionId =
            normalizeToolIdValue(viewPayload.sessionId) ||
            normalizeToolIdValue(browserPayload.sessionId) ||
            outputSessionId;
          setPreservedStreamSessionId(outputSessionId);
          const now = Date.now();
          const windowId =
            normalizeToolIdValue(viewPayload.windowId) ||
            navigatedWindowId ||
            normalizeToolIdValue(browserPayload.windowId) ||
            matchingBrowserTab?.windowId ||
            streamId;
          const tabId =
            normalizeToolIdValue(viewPayload.tabId) ||
            navigatedTabId ||
            normalizeToolIdValue(browserPayload.tabId) ||
            matchingBrowserTab?.tabId ||
            undefined;
          const browserWindowTitle =
            (typeof viewPayload.tabTitle === 'string' && viewPayload.tabTitle.trim()) ||
            (typeof viewPayload.title === 'string' && viewPayload.title.trim()) ||
            (typeof browserPayload.tabName === 'string' && browserPayload.tabName.trim()) ||
            (typeof browserPayload.title === 'string' && browserPayload.title.trim()) ||
            matchingBrowserTab?.title ||
            getConfiguredStreamLabel(stream);
          const browserAppId =
            normalizeToolIdValue(viewPayload.appId) ||
            normalizeToolIdValue(browserPayload.appId) ||
            'com.google.Chrome';
          const screenshotPath =
            normalizeToolIdValue(viewPayload.screenshotPath) ||
            normalizeToolIdValue(viewPayload.sessionAssetUri) ||
            normalizeToolIdValue(viewPayload.thumbnailPath);
          useLiveStreamStore.getState().updateStream(
            outputSessionId,
            buildConfiguredStreamPlaceholder(stream, outputSessionId, targetEmployeeId, {
              streamId,
              windowId,
              ...(tabId ? { tabId } : {}),
              appId: browserAppId,
              appName: getConfiguredStreamLabel(stream),
              windowName: browserWindowTitle,
              type: 'browser',
              timestamp: now,
              createdAt: now,
              updatedAt: now,
              ...(screenshotPath
                ? {
                    frames: [
                      {
                        type: 'visual',
                        path: screenshotPath,
                        timestamp: now,
                      },
                    ],
                  }
                : {}),
            }),
            targetEmployeeId
          );
          await upsertLiveStreamMetadata({
            sessionId: outputSessionId,
            employeeId: targetEmployeeId,
            streamId,
            displayName: getConfiguredStreamLabel(stream),
            alias: getConfiguredStreamAlias(stream),
            appId: browserAppId,
            appName: getConfiguredStreamLabel(stream),
            windowId,
            windowName: browserWindowTitle,
            streamType: 'browser',
            tabId,
            tabName: getConfiguredStreamLabel(stream),
            url,
            reason: `${reason}: persist browser stream metadata`,
          });
          requestWebRtcRetryForStream(getWebRtcLiveStreamKey(outputSessionId, streamId));
          if (streamId && shouldFocusStream) {
            handleFocusLiveStream(outputSessionId, streamId);
          }
          setLaunchState(null);
          forceHydrateLiveStreams(outputSessionId, targetEmployeeId);
          return true;
        } else if (streamKind === 'app') {
          if (!stream.appId || !stream.appId.trim()) {
            throw new Error(`${getConfiguredStreamLabel(stream)} does not have an appId.`);
          }
          try {
            let desktopResult = await p1_desktopTools.desktop(
              {
                action: 'view',
                appId: stream.appId.trim(),
                visionMode: 'skip',
                streamTransport: 'webrtc',
                fast: true,
              } as any,
              `${reason}: view app stream`,
              {
                employeeId: targetEmployeeId,
                sessionId,
                source: 'user',
                userHidden: true,
                userInitiated: true,
              }
            );
            if (!desktopResult.success) {
              const openResult = await p1_desktopTools.desktop(
                {
                  action: 'open',
                  appId: stream.appId.trim(),
                  waitForLaunch: true,
                  activateApp: false,
                } as any,
                `${reason}: open app`,
                {
                  employeeId: targetEmployeeId,
                  sessionId,
                  source: 'user',
                  userHidden: true,
                  userInitiated: true,
                }
              );
              if (!openResult.success) {
                throw new Error(
                  openResult.error || `Failed to open ${getConfiguredStreamLabel(stream)}.`
                );
              }
              desktopResult = await p1_desktopTools.desktop(
                {
                  action: 'view',
                  appId: stream.appId.trim(),
                  visionMode: 'skip',
                  streamTransport: 'webrtc',
                  fast: true,
                } as any,
                `${reason}: view app stream after open`,
                {
                  employeeId: targetEmployeeId,
                  sessionId,
                  source: 'user',
                  userHidden: true,
                  userInitiated: true,
                }
              );
            }
            const desktopPayload = getToolPayload(desktopResult);
            const streamId =
              normalizeToolIdValue(desktopPayload.streamId) ||
              normalizeToolIdValue(desktopPayload.windowId);
            if (desktopResult.success && streamId) {
              outputSessionId = normalizeToolIdValue(desktopPayload.sessionId) || outputSessionId;
              setPreservedStreamSessionId(outputSessionId);
              const now = Date.now();
              const windowId = normalizeToolIdValue(desktopPayload.windowId) || streamId;
              useLiveStreamStore.getState().updateStream(
                outputSessionId,
                buildConfiguredStreamPlaceholder(stream, outputSessionId, targetEmployeeId, {
                  streamId,
                  windowId,
                  timestamp: now,
                  createdAt: now,
                  updatedAt: now,
                }),
                targetEmployeeId
              );
              await upsertLiveStreamMetadata({
                sessionId: outputSessionId,
                employeeId: targetEmployeeId,
                streamId,
                displayName: getConfiguredStreamLabel(stream),
                alias: getConfiguredStreamAlias(stream),
                appId: stream.appId.trim(),
                appName: getConfiguredStreamLabel(stream),
                windowId,
                windowName: getConfiguredStreamLabel(stream),
                streamType: getConfiguredStreamType(stream) || 'app',
                reason: `${reason}: persist app stream metadata`,
              });
              requestWebRtcRetryForStream(getWebRtcLiveStreamKey(outputSessionId, streamId));
              if (shouldFocusStream) {
                handleFocusLiveStream(outputSessionId, streamId);
              }
            } else if (terminalStreamId && shouldFocusStream) {
              handleSelectLiveStreamTile(terminalStreamId);
            }
          } catch {
            if (terminalStreamId && shouldFocusStream) {
              handleSelectLiveStreamTile(terminalStreamId);
            }
          }
        } else if (terminalStreamId && shouldFocusStream) {
          handleSelectLiveStreamTile(terminalStreamId);
        }

        setLaunchState(null);
        forceHydrateLiveStreams(outputSessionId, targetEmployeeId);
        return true;
      } catch (error) {
        console.warn('[NewChatPage] Failed to start configured workspace stream:', error);
        setLaunchState('error');
        return false;
      }
    },
    [
      activeRouteSessionId,
      employeeId,
      ensureDraftSession,
      getCreatedSessionEmployeeId,
      hasConfiguredWorkspaceStreams,
      handleFocusLiveStream,
      handleFocusedDesktopAction,
      handleSelectLiveStreamTile,
      isDefaultSelectedWorkspace,
      liveStreams,
      effectiveRemoteWorkspaceTaskScopeId,
      routeChatEmployeeId,
      selectedWorkspace.id,
      sessionLaunchEmployeeId,
      showError,
      startScriptsById,
    ]
  );

  React.useEffect(() => {
    if (!canStartWorkspaceStreams) {
      return;
    }
    if (concreteRouteSessionId) {
      return;
    }
    if (!canAutostartConfiguredWorkspaceStreams) {
      return;
    }
    if (visibleConfiguredStreams.length === 0) {
      return;
    }
    const workspaceKey =
      effectiveRemoteWorkspaceTaskScopeId ||
      (!isDefaultSelectedWorkspace ? selectedWorkspace.id : 'default');
    const streamAutostartScopeKey = [effectiveRemoteDeviceId || 'device', workspaceKey].join(':');
    const streamsToStart = visibleConfiguredStreams.filter(stream => {
      if (!shouldAutostartConfiguredStream(stream)) {
        return false;
      }
      if (configuredStreamLaunchState[stream.id] === 'starting') {
        return false;
      }
      if (configuredStreamHasActiveLiveMatch(stream, liveStreams)) {
        return false;
      }
      const autostartKey = `${streamAutostartScopeKey}:${stream.id}`;
      if (configuredStreamAutostartKeysRef.current.has(autostartKey)) {
        return false;
      }
      return true;
    });
    if (streamsToStart.length === 0) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const maxAutostartVisualStreams = getMaxAutostartWorkspaceVisualStreams(
        selectedWorkspace.runtimeConfig?.resourcePolicy?.maxAutostartVisualStreams
      );
      const activeVisualStreamKeys = new Set<string>();
      for (const stream of liveStreams) {
        if (!isVisualLiveStream(stream)) {
          continue;
        }
        activeVisualStreamKeys.add(
          `${stream.sessionId ?? streamSessionId ?? ''}:${stream.streamId}`
        );
      }
      let visualStartsRemaining = Math.max(
        0,
        maxAutostartVisualStreams -
          activeVisualStreamKeys.size -
          (desktopStreamStartState === 'starting' ? 1 : 0)
      );
      const shouldOpenVisualSurfaceForStream = (stream: WorkspaceConfiguredStream): boolean => {
        if (!isVisualConfiguredStream(stream)) {
          return false;
        }
        if (!Number.isFinite(maxAutostartVisualStreams)) {
          return true;
        }
        if (visualStartsRemaining <= 0) {
          return false;
        }
        visualStartsRemaining -= 1;
        return true;
      };
      const startedStartKeys = new Set<string>();
      const shouldRunStreamStartScript = (stream: WorkspaceConfiguredStream): boolean => {
        if (stream.runPolicy === 'manual') {
          return false;
        }
        const startKey = getConfiguredStreamStartKey(stream);
        if (startedStartKeys.has(startKey)) {
          return false;
        }
        startedStartKeys.add(startKey);
        return true;
      };
      const focusedStreamIds = new Set(configuredFocusedStreams.map(stream => stream.id));
      const focusedStreamsToStart = streamsToStart.filter(stream =>
        focusedStreamIds.has(stream.id)
      );
      const sideStreamsToStart = streamsToStart.filter(
        stream => !focusedStreamIds.has(stream.id) && stream.type !== 'desktop'
      );
      sideStreamsToStart.sort((left, right) => {
        const priorityDelta =
          getConfiguredStreamAutostartPriority(left) - getConfiguredStreamAutostartPriority(right);
        return (
          priorityDelta ||
          visibleConfiguredStreams.indexOf(left) - visibleConfiguredStreams.indexOf(right)
        );
      });

      for (const [index, stream] of focusedStreamsToStart.entries()) {
        if (cancelled) {
          return;
        }
        const delayMs = getConfiguredStreamAutostartDelayMs(stream, index);
        if (delayMs > 0) {
          await waitForConfiguredStreamAutostart(delayMs);
          if (cancelled) {
            return;
          }
        }
        const autostartKey = `${streamAutostartScopeKey}:${stream.id}`;
        if (configuredStreamAutostartKeysRef.current.has(autostartKey)) {
          continue;
        }
        const shouldOpenVisualSurface = shouldOpenVisualSurfaceForStream(stream);
        if (isVisualConfiguredStream(stream) && !shouldOpenVisualSurface) {
          continue;
        }
        configuredStreamAutostartKeysRef.current.add(autostartKey);
        const started = await handleConfiguredStreamAction(stream, {
          focusStream: false,
          runStartScript: shouldRunStreamStartScript(stream),
          openVisualSurface: shouldOpenVisualSurface,
          suppressErrorToast: true,
        });
        if (!started) {
          configuredStreamAutostartKeysRef.current.delete(autostartKey);
        }
        if (
          !cancelled &&
          getConfiguredStreamKind(stream) !== 'browser' &&
          !configuredStreamHasActiveLiveMatch(stream, liveStreamsRef.current)
        ) {
          configuredStreamAutostartKeysRef.current.delete(autostartKey);
        }
      }

      if (cancelled) {
        return;
      }
      for (const [index, stream] of sideStreamsToStart.entries()) {
        if (cancelled) {
          return;
        }
        const delayMs = getConfiguredStreamAutostartDelayMs(stream, index);
        if (delayMs > 0) {
          await waitForConfiguredStreamAutostart(delayMs);
          if (cancelled) {
            return;
          }
        }
        const autostartKey = `${streamAutostartScopeKey}:${stream.id}`;
        if (configuredStreamAutostartKeysRef.current.has(autostartKey)) {
          continue;
        }
        const shouldOpenVisualSurface = isVisualConfiguredStream(stream)
          ? shouldOpenVisualSurfaceForStream(stream)
          : false;
        if (isVisualConfiguredStream(stream) && !shouldOpenVisualSurface) {
          continue;
        }
        configuredStreamAutostartKeysRef.current.add(autostartKey);
        const started = await handleConfiguredStreamAction(stream, {
          focusStream: false,
          runStartScript: shouldRunStreamStartScript(stream),
          openVisualSurface: shouldOpenVisualSurface,
          suppressErrorToast: true,
        });
        if (!started) {
          configuredStreamAutostartKeysRef.current.delete(autostartKey);
        }
        if (
          !cancelled &&
          getConfiguredStreamKind(stream) !== 'browser' &&
          !configuredStreamHasActiveLiveMatch(stream, liveStreamsRef.current)
        ) {
          configuredStreamAutostartKeysRef.current.delete(autostartKey);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    configuredStreamLaunchState,
    configuredFocusedStreams,
    employeeId,
    activeRouteSessionId,
    canAutostartConfiguredWorkspaceStreams,
    concreteRouteSessionId,
    desktopStreamStartState,
    draftSessionId,
    getCreatedSessionEmployeeId,
    handleConfiguredStreamAction,
    hasConfiguredWorkspaceStreams,
    isDefaultSelectedWorkspace,
    canStartWorkspaceStreams,
    liveStreams,
    liveStreamsRef,
    remoteHeaderSelectedDeviceId,
    remoteScopeDeviceId,
    effectiveRemoteWorkspaceTaskScopeId,
    routeDeviceId,
    selectedWorkspace.id,
    selectedWorkspace.runtimeConfig?.resourcePolicy?.maxAutostartVisualStreams,
    streamSessionId,
    visibleConfiguredStreams,
  ]);

  React.useEffect(() => {
    if (
      !canStartWorkspaceStreams ||
      concreteRouteSessionId ||
      visibleConfiguredStreams.length === 0
    ) {
      return;
    }
    if (!canAutostartConfiguredWorkspaceStreams) {
      return;
    }
    if (!desktopLiveStream || desktopStreamStartState === 'starting') {
      return;
    }

    const workspaceKey =
      effectiveRemoteWorkspaceTaskScopeId ||
      (!isDefaultSelectedWorkspace ? selectedWorkspace.id : 'default');
    const streamAutostartScopeKey = [effectiveRemoteDeviceId || 'device', workspaceKey].join(':');
    const maxAutostartVisualStreams = getMaxAutostartWorkspaceVisualStreams(
      selectedWorkspace.runtimeConfig?.resourcePolicy?.maxAutostartVisualStreams
    );
    const activeVisualStreamCount = liveStreams.filter(isVisualLiveStream).length;
    const focusedStreamIds = new Set(configuredFocusedStreams.map(stream => stream.id));
    const sideStreamsToStart = visibleConfiguredStreams
      .filter(stream => !focusedStreamIds.has(stream.id))
      .filter(stream => isVisualConfiguredStream(stream))
      .filter(stream => shouldAutostartConfiguredStream(stream))
      .filter(stream => configuredStreamLaunchState[stream.id] !== 'starting')
      .filter(stream => !configuredStreamHasActiveLiveMatch(stream, liveStreams))
      .filter(stream => {
        const autostartKey = `${streamAutostartScopeKey}:side:${stream.id}`;
        return !configuredSideStreamAutostartKeysRef.current.has(autostartKey);
      })
      .sort((left, right) => {
        const priorityDelta =
          getConfiguredStreamAutostartPriority(left) - getConfiguredStreamAutostartPriority(right);
        return (
          priorityDelta ||
          visibleConfiguredStreams.indexOf(left) - visibleConfiguredStreams.indexOf(right)
        );
      });

    if (sideStreamsToStart.length === 0) {
      return;
    }

    void (async () => {
      let visualStartsRemaining = Number.isFinite(maxAutostartVisualStreams)
        ? Math.max(0, maxAutostartVisualStreams - activeVisualStreamCount)
        : Number.POSITIVE_INFINITY;
      debugNewChatStreams('side-stream-autostart-candidates', {
        workspaceKey,
        streamAutostartScopeKey,
        maxAutostartVisualStreams,
        activeVisualStreamCount,
        visualStartsRemaining,
        streamIds: sideStreamsToStart.map(stream => stream.id),
      });

      for (const [index, stream] of sideStreamsToStart.entries()) {
        if (visualStartsRemaining <= 0) {
          return;
        }
        const autostartKey = `${streamAutostartScopeKey}:side:${stream.id}`;
        configuredSideStreamAutostartKeysRef.current.add(autostartKey);
        const delayMs = getConfiguredStreamAutostartDelayMs(stream, index);
        if (delayMs > 0) {
          await waitForConfiguredStreamAutostart(delayMs);
        }
        if (configuredStreamHasActiveLiveMatch(stream, liveStreamsRef.current)) {
          configuredSideStreamAutostartKeysRef.current.delete(autostartKey);
          continue;
        }
        visualStartsRemaining -= 1;
        const started = await handleConfiguredStreamAction(stream, {
          focusStream: false,
          runStartScript: false,
          openVisualSurface: true,
          suppressErrorToast: true,
        });
        if (!started || !configuredStreamHasActiveLiveMatch(stream, liveStreamsRef.current)) {
          configuredSideStreamAutostartKeysRef.current.delete(autostartKey);
        }
      }
    })();
  }, [
    concreteRouteSessionId,
    configuredFocusedStreams,
    configuredStreamLaunchState,
    canAutostartConfiguredWorkspaceStreams,
    desktopLiveStream,
    desktopStreamStartState,
    handleConfiguredStreamAction,
    isDefaultSelectedWorkspace,
    canStartWorkspaceStreams,
    liveStreams,
    liveStreamsRef,
    remoteHeaderSelectedDeviceId,
    remoteScopeDeviceId,
    effectiveRemoteWorkspaceTaskScopeId,
    routeDeviceId,
    selectedWorkspace.id,
    selectedWorkspace.runtimeConfig?.resourcePolicy?.maxAutostartVisualStreams,
    visibleConfiguredStreams,
  ]);

  const refreshQueuedMessages = React.useCallback(
    async (sessionIdOverride?: string | null) => {
      const activeSessionId = sessionIdOverride ?? todoSessionId;
      if (!activeSessionId) {
        setQueuedMessages([]);
        return;
      }

      try {
        const result = await p1_todoTools.todo({ action: 'view' }, 'UI: Load session todos', {
          employeeId,
          sessionId: activeSessionId,
          source: 'user',
          userInitiated: true,
          persistExecution: false,
        });
        if (!result.success || !result.data) {
          setQueuedMessages([]);
          return;
        }
        const rawTodos =
          (result.data as { todos?: unknown[]; items?: unknown[] }).todos ??
          (result.data as { todos?: unknown[]; items?: unknown[] }).items ??
          [];
        const todos = normalizeTodos(Array.isArray(rawTodos) ? rawTodos : []);
        setQueuedMessages(todos);
      } catch (error) {
        console.error('[NewChatPage] Failed to refresh todos:', error);
      }
    },
    [employeeId, todoSessionId]
  );

  React.useEffect(() => {
    setDraftSessionId(null);
    setQueuedMessages([]);
    draftSessionPromiseRef.current = null;
  }, [mobileComposerDraftStorageKey, selectedWorkspace.id]);

  React.useEffect(() => {
    if (!todoSessionId) {
      return;
    }
    void refreshQueuedMessages(todoSessionId);
  }, [refreshQueuedMessages, todoSessionId]);

  const handleSubmit = React.useCallback(
    async (draftOverride?: string) => {
      const effectiveDraft = typeof draftOverride === 'string' ? draftOverride : draft;
      const hasLaunchContent =
        effectiveDraft.trim().length > 0 ||
        pendingAttachments.length > 0 ||
        queuedMessages.length > 0;
      writeDevNewChatDebug({
        stage: 'handleSubmitStart',
        hasLaunchContent,
        draftLength: effectiveDraft.trim().length,
        attachmentCount: pendingAttachments.length,
        queuedMessageCount: queuedMessages.length,

        employeeId,
        draftSessionId,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      console.log('[NewChatPage] handleSubmit:start', {
        hasLaunchContent,
        draftLength: effectiveDraft.trim().length,
        attachmentCount: pendingAttachments.length,
        queuedMessageCount: queuedMessages.length,

        employeeId,
        draftSessionId,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      if (!hasLaunchContent) {
        return;
      }

      // Clear the controlled composer before any session or overlay work so the
      // submitted text disappears as soon as the user sends it. If launching
      // fails, restore only when the user has not started a new draft.
      setDraft('');
      const restoreSubmittedDraft = () => {
        if (!effectiveDraft) {
          return;
        }
        setDraft(currentDraft => (currentDraft.length === 0 ? effectiveDraft : currentDraft));
      };


        const submissionScope = {
          account: useWebChatDockStore.getState().accountScopeKey,
          workspace: selectedWorkspace.id,
          deviceId: effectiveRemoteDeviceId ?? null,
          authEpoch: useRemoteScopeStore.getState().cacheEpoch,
        };
        if (
          !beginSubmission({
            message: effectiveDraft.trim(),
            windowed: shouldOpenNewChatAsMiniChat(),
            agentName: agentDisplayName,
            attachmentNames: pendingAttachments.map(
              attachment => attachment.name || attachment.file.name
            ),
          })
        ) {
          return;
        }
        setLaunchingText(true);
        let launchHandedOff = false;
        try {
          const trimmedDraft = effectiveDraft.trim();
          // Session initialization and local file reads are independent. Start both now.
          const [resolvedSessionId, initialAttachments] = await Promise.all([
            draftSessionId && createdSessionDirectoriesRef.current[draftSessionId] === selectedProjectDirectory ? Promise.resolve(draftSessionId) : createSession(),
            pendingAttachments.length > 0
              ? Promise.all(pendingAttachments.map(buildAttachmentPayloadFromPending))
              : Promise.resolve(undefined),
          ]);
          console.log('[NewChatPage] handleSubmit:createSession', {
            draftLength: trimmedDraft.length,
            attachmentCount: initialAttachments?.length ?? 0,
            queuedMessageCount: queuedMessages.length,
          });
          const launchEmployeeId =
            getCreatedSessionEmployeeId(
              resolvedSessionId,
              workspaceLaunchEmployeeId || sessionLaunchEmployeeId || primaryAssistantId
            ) ||
            workspaceLaunchEmployeeId ||
            sessionLaunchEmployeeId ||
            primaryAssistantId;
          if (!launchEmployeeId || (!isDefaultSelectedWorkspace && launchEmployeeId === ROOT_EMPLOYEE_ID && !endpointRootAssistantReady)) {
            throw new Error('The workspace assistant is still loading. Please try again.');
          }
          console.log('[NewChatPage] handleSubmit:createSession:done', {
            resolvedSessionId,
            launchEmployeeId,
          });
          markOptimisticRemoteSessionActive(resolvedSessionId, launchEmployeeId, agentDisplayName);
          // Seed the scoped transcript synchronously before mounting its canonical window.
          // Dispatch acknowledgement may arrive much later than initialization.
          let dispatch: Promise<void> | undefined;
          if (trimmedDraft.length > 0 || (initialAttachments?.length ?? 0) > 0) {
            dispatch = queuePendingRemoteNewChatLaunch({
              sessionId: resolvedSessionId,
              employeeId: launchEmployeeId,
              deviceId: effectiveRemoteDeviceId,
              message: trimmedDraft,
              attachments: initialAttachments,
            });
            // Dispatch synchronously saves its own payload for failed-send retries.
            // Consume only this submission before navigation exposes a new composer;
            // a retry acknowledgement may arrive after this page has unmounted.
            launchHandedOff = handoffNewChatAttachments(
              resolvedSessionId,
              attachmentKey,
              pendingAttachments
            );
          }
          setQueuedMessages([]);
          setDraftSessionId(null);
          retainSubmissionHandoff(
            { ...submissionScope, sessionId: resolvedSessionId, employeeId: launchEmployeeId },
            {
              message: trimmedDraft,
              attachmentNames: pendingAttachments.map(a => a.name || a.file.name),
              agentName: agentDisplayName,
            }
          );
          openLaunchedTextChat(resolvedSessionId, launchEmployeeId);
          hideSubmission();
          await dispatch;
          console.log('[NewChatPage] handleSubmit:navigate', {
            sessionId: resolvedSessionId,
            mode: 'text',
            hasPendingInitialSend: trimmedDraft.length > 0 || (initialAttachments?.length ?? 0) > 0,
          });
        } catch (error) {
          clearSubmissionHandoff();
          // The launched chat owns retries after handoff. Restoring here would
          // duplicate its text and attachments in a subsequent new chat.
          if (!launchHandedOff) restoreSubmittedDraft();
          console.error('[NewChatPage] Failed to launch scoped remote chat:', JSON.stringify({
            employeeId: sessionLaunchEmployeeId,
            draftLength: effectiveDraft.trim().length,
            attachmentCount: pendingAttachments.length,
            queuedMessageCount: queuedMessages.length,

            chatContext: runtimeAPI.getContext(),
            remoteScoped: isRemoteScopedLocation(),
            error: toErrorLog(error),
          }));
          writeDevNewChatDebug({
            stage: 'handleSubmitError',
            error: toErrorLog(error),
            chatContext: runtimeAPI.getContext(),
            remoteScoped: isRemoteScopedLocation(),
          });
          showError(
            error instanceof Error && error.message
              ? error.message
              : 'Failed to start a new chat session.'
          );
        } finally {
          setLaunchingText(false);
          endSubmission();
        }
        return;
      },
    [
      agentDisplayName,
      beginSubmission,
      hideSubmission,
      endSubmission,
      retainSubmissionHandoff,
      clearSubmissionHandoff,
      selectedWorkspace.id,
      effectiveRemoteDeviceId,
      shouldOpenNewChatAsMiniChat,
      isDefaultSelectedWorkspace,
      endpointRootAssistantReady,

      sessionLaunchEmployeeId,
      workspaceLaunchEmployeeId,
      draft,
      buildAttachmentPayloadFromPending,
      createSession,
      selectedProjectDirectory,
      ensureDraftSession,
      getCreatedSessionEmployeeId,
      employeeId,
      openLaunchedTextChat,

      attachmentSessionId,
      attachmentKey,
      submissionAccount,
      effectiveRemoteDeviceId,
      pendingAttachments,
      primaryAssistantId,
      queuePendingRemoteNewChatLaunch,
      queuedMessages.length,
      effectiveRemoteWorkspaceTaskScopeId,
      selectedWorkspace.id,
      showError,
    ]
  );

  const handleAskMillyAboutHiring = React.useCallback(() => {
    const message = 'I want to hire a team.';
    if (concreteRouteSessionId) {
      void runtimeAPI.sendMessage(message, employeeId, concreteRouteSessionId, {
      });
      return;
    }
    void handleSubmit(message);
  }, [
    employeeId,
    concreteRouteSessionId,
    effectiveRemoteWorkspaceTaskScopeId,
    handleSubmit,
    isDefaultSelectedWorkspace,
    selectedWorkspace.id,
  ]);

  const handleStartVoice = React.useCallback(
    async (transcript: string) => {

        setLaunchingVoice(true);
        try {
          void loadRemoteChatPage().catch(() => {});
          const voiceSessionId = await createSession();
          if (!voiceSessionId) return;
          const voiceEmployeeId =
            getCreatedSessionEmployeeId(voiceSessionId, sessionLaunchEmployeeId || employeeId) || employeeId;
          markOptimisticRemoteSessionActive(voiceSessionId, voiceEmployeeId, agentDisplayName);
          openChatViewForSession(voiceSessionId, { mode: 'voice', employeeId: voiceEmployeeId });
          const voiceModeResult = await runtimeAPI.updateVoiceMode(
            voiceEmployeeId,
            voiceSessionId,
            true
          );
          if (!voiceModeResult.success)
            throw new Error(voiceModeResult.error || 'Failed to enable voice mode');
          if (transcript.trim()) {
            await queuePendingRemoteNewChatLaunch({
              message: transcript.trim(),
              employeeId: voiceEmployeeId,
              sessionId: voiceSessionId,
              deviceId: effectiveRemoteDeviceId,
            });
          }
        } catch (error) {
          console.error('[NewChatPage] Failed to launch scoped remote voice session:', error);
          showError('Failed to start a new voice session.');
        } finally {
          setLaunchingVoice(false);
        }
        return;
      },
    [
      employeeId,
      agentDisplayName,

      createSession,
      getCreatedSessionEmployeeId,
      sessionLaunchEmployeeId,
      showError,
      effectiveRemoteWorkspaceTaskScopeId,
      isDefaultSelectedWorkspace,
      selectedWorkspace.id,
      openChatViewForSession,
      queuePendingRemoteNewChatLaunch,
      effectiveRemoteDeviceId,
    ]
  );

  const handleAddTodo = React.useCallback(
    async (content: string) => {
      const sessionId = activeRouteSessionId ?? (await ensureDraftSession());
      if (!sessionId) {
        return;
      }
      const trimmedContent = content.trim();
      if (!trimmedContent) {
        return;
      }
      try {
        const result = await p1_todoTools.todo(
          {
            action: 'add',
            items: [trimmedContent],
          },
          'User added todo item',
          {
            employeeId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to add todo');
        }
        await refreshQueuedMessages(sessionId);
      } catch (error) {
        console.error('[NewChatPage] Failed to add todo:', error);
        showError('Failed to add todo.');
      }
    },
    [activeRouteSessionId, employeeId, ensureDraftSession, refreshQueuedMessages, showError]
  );

  const handleCancelTodo = React.useCallback(
    async (todoId: string) => {
      const sessionId = todoSessionId;
      if (!sessionId) {
        return;
      }
      try {
        const result = await p1_todoTools.todo(
          {
            action: 'mark_done',
            todoId,
            cancelledType: 'no_longer_needed',
            cancelledReason: 'Cancelled by user',
          },
          'User cancelled todo item',
          {
            employeeId,
            sessionId,
            source: 'user',
            userInitiated: true,
          }
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to cancel todo');
        }
        await refreshQueuedMessages(sessionId);
      } catch (error) {
        console.error('[NewChatPage] Failed to cancel todo:', error);
        showError('Failed to cancel task.');
      }
    },
    [employeeId, refreshQueuedMessages, showError, todoSessionId]
  );

  const handleMarkTodoDone = React.useCallback(
    async (todoId: string) => {
      void todoId;
      showError('Todo completion requires validated proof from the agent.');
    },
    [showError]
  );

  const compactDesktopStream = React.useMemo(() => {
    if (stableEmbeddedLiveStream) return stableEmbeddedLiveStream;
    const configured = configuredDesktopStream ?? initialDesktopPlaceholderStream;
    if (!configured || !streamOnlySessionId || !employeeId) return null;
    return buildConfiguredStreamPlaceholder(configured, streamOnlySessionId, employeeId, {
      status: desktopStreamStartState === 'error' ? 'error' : 'running',
    });
  }, [
    stableEmbeddedLiveStream,
    configuredDesktopStream,
    initialDesktopPlaceholderStream,
    streamOnlySessionId,
    employeeId,
    desktopStreamStartState,
  ]);
  const canSend =
    !employeeConnectionPending && (draft.trim().length > 0 || pendingAttachments.length > 0);
  const activeChatSessionId = concreteRouteSessionId;
  const auditMode =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('audit')?.trim()
      : null;
  const isAuditChatRoute = Boolean(
    activeChatSessionId && (auditMode === '1' || auditMode === 'full')
  );
  const activeChatEmployeeId = activeChatSessionId
    ? (activeChatSessionId === activeRouteSessionId
        ? normalizeSessionEmployeeId(activeConversationEmployeeId)
        : null) ||
      getCreatedSessionEmployeeId(activeChatSessionId, null) ||
      ''
    : employeeId;
  const activeChatIdentityKey =
    activeChatSessionId && activeChatEmployeeId
      ? miniChatIdentityKey({
          sessionId: activeChatSessionId,
          employeeId: activeChatEmployeeId,
          deviceId: effectiveRemoteDeviceId,
        })
      : activeChatSessionId;
  const localSubmittedTurn = (isPrivateNativeRuntimeView() || remoteScopeAuthReady)
    ? selectSubmissionHandoff({
        account: submissionAccount,
        workspace: selectedWorkspace.id,
        deviceId: effectiveRemoteDeviceId ?? null,
        employeeId: activeChatEmployeeId,
        sessionId: activeChatSessionId ?? '',
        authEpoch: submissionAuthEpoch,
      })
    : null;
  const desktopMetadataSessionId =
    activeChatSessionId ?? (shouldUseCompactStreamStage ? compactDesktopStream?.sessionId : null);
  const chatDesktopParticipants = useAssignedStreamDevices({
    enabled: Boolean(desktopMetadataSessionId && activeChatEmployeeId),
    sessionId: desktopMetadataSessionId,
    employeeId: activeChatEmployeeId,
    deviceId: runtimeDeviceId,
  });
  const defaultCompactDesktopPreview =
    shouldUseCompactStreamStage && compactDesktopStream?.sessionId ? (
      <CollapsedStreamPreview
        sessionId={compactDesktopStream.sessionId}
        streamId={compactDesktopStream.streamId}
        stream={compactDesktopStream}
        deviceId={runtimeDeviceId}
        previewImageSrc={
          chatDesktopParticipants.participants.find(
            participant => participant.deviceId === headerSelectorSelectedDeviceId
          )?.thumbnailUri
        }
        platform={
          chatDesktopParticipants.participants.find(
            participant => participant.deviceId === headerSelectorSelectedDeviceId
          )?.platform
        }
        emphasized
        allowLiveWebRtcPreview={false}
        onExpand={() => {
          if (stableEmbeddedLiveStream) {
            handleSelectLiveStreamTile(stableEmbeddedLiveStream.streamId);
            return;
          }
          void handleFocusedDesktopAction({ focusStream: false }).then(result => {
            if (result) handleFocusLiveStream(result.sessionId, result.streamId);
          });
        }}
      />
    ) : null;

  const selectedDesktopParticipant = chatDesktopParticipants.selectedParticipant;
  const participantDesktopScope = JSON.stringify([
    activeChatSessionId,
    activeChatEmployeeId,
    embeddedStreamWorkspaceId,
    headerSelectorSelectedDeviceId,
  ]);
  React.useEffect(() => {
    if (
      !activeChatSessionId ||
      readPreferredRemoteChatSurface(activeChatSessionId) !== 'desktop' ||
      !compactDesktopStream
    )
      return;
    // Reuse the same presentation state as clicking the desktop preview. A mini-chat
    // handoff may arrive before any frame; the scoped desktop placeholder can attach it.
    if (openNativeMobileDesktop(compactDesktopStream)) return;
    setParticipantDesktopOpenScope(participantDesktopScope);
    setFocusedLiveStreamId(compactDesktopStream.streamId);
    if (isCompactStreamViewport) setFullscreenLiveStreamId(compactDesktopStream.streamId);
  }, [
    activeChatSessionId,
    participantDesktopScope,
    compactDesktopStream?.streamId,
    isCompactStreamViewport,
  ]);
  React.useEffect(() => {
    if (!activeChatSessionId) return;
    const eventName = `aglit-session-event-${activeChatSessionId}`;
    const revealLinkedDesktop = (event: Event) => {
      if ((event as CustomEvent<{ type?: string }>).detail?.type !== 'live_stream_expand') return;
      if (openNativeMobileDesktop(compactDesktopStream)) return;
      setParticipantDesktopOpenScope(participantDesktopScope);
      if (compactDesktopStream) {
        setFocusedLiveStreamId(compactDesktopStream.streamId);
        if (isCompactStreamViewport) setFullscreenLiveStreamId(compactDesktopStream.streamId);
      }
    };
    window.addEventListener(eventName, revealLinkedDesktop);
    return () => window.removeEventListener(eventName, revealLinkedDesktop);
  }, [
    activeChatSessionId,
    participantDesktopScope,
    compactDesktopStream?.streamId,
    isCompactStreamViewport,
  ]);
  const participantDesktopOpen =
    participantDesktopOpenScope === participantDesktopScope && Boolean(compactDesktopStream);
  const participantBaseStream = participantDesktopOpen
    ? compactDesktopStream
    : streamStagePrimaryStream;
  const showVmStreamStage = vmDisplayVisible || Boolean(participantBaseStream && !isVisualLiveStream(participantBaseStream));
  const showConversationTextOnly = shouldShowConversationTextOnly({
    hasActiveChat: Boolean(activeChatSessionId),
    participantDesktopOpen,
    hasStreamStageSurface: showVmStreamStage && Boolean(participantBaseStream || streamStagePrimaryConfiguredStream),
    isRemoteLaunchedDesktopView: vmDisplayVisible && isRemoteLaunchedDesktopView,
    isAuditChatRoute,
    isCompactChat: isCompactStreamViewport,
  });
  const selectedEmployeeDesktop =
    selectedDesktopParticipant &&
    selectedDesktopParticipant.deviceId !== headerSelectorSelectedDeviceId
      ? selectedDesktopParticipant
      : null;
  // Participant selection changes desktop routing only. Browser and terminal
  // streams retain the device/session that owns their original stream.
  const focusedEmployeeDesktop = isDesktopLiveStream(participantBaseStream)
    ? selectedEmployeeDesktop
    : null;
  const primaryStreamDeviceId = focusedEmployeeDesktop?.deviceId ?? headerSelectorSelectedDeviceId;
  const primaryStreamIsDemoComputer = isDemoDesktopStreamDevice({
    deviceId: primaryStreamDeviceId,
    devices: headerSelectorDevices,
    fallbackIsDemoComputer: isDemoComputer === true,
  });
  const participantPrimaryStream = React.useMemo(() => {
    if (!selectedDesktopParticipant || !isDesktopLiveStream(participantBaseStream))
      return participantBaseStream;
    return {
      ...participantBaseStream!,
      employeeId: selectedDesktopParticipant.employeeId,
      sessionId: selectedDesktopParticipant.sessionId,
      appName: selectedDesktopParticipant.desktopLabel,
      windowName: selectedDesktopParticipant.desktopLabel,
      ...(selectedEmployeeDesktop ? { frames: [], displayBounds: undefined } : {}),
      desktopPlatform: selectedDesktopParticipant.platform,
    } as LiveStream;
  }, [selectedDesktopParticipant, selectedEmployeeDesktop, participantBaseStream]);
  const embeddedLiveStreamExpanded = isSelectedStreamExpanded({
    selectedStreamId: fullscreenLiveStreamId,
    liveStreamId: expandedLiveStream?.streamId,
    placeholderStreamId: compactDesktopStream?.streamId,
  });
  const openChatDesktopFullscreen = React.useCallback(() => {
    if (openNativeMobileDesktop(compactDesktopStream)) return;
    setParticipantDesktopOpenScope(participantDesktopScope);
    if (compactDesktopStream) {
      setFocusedLiveStreamId(compactDesktopStream.streamId);
      if (isCompactStreamViewport) setFullscreenLiveStreamId(compactDesktopStream.streamId);
    }
  }, [participantDesktopScope, compactDesktopStream?.streamId, isCompactStreamViewport]);
  // Apply the URL launch intent once per route; closing fullscreen stays closed.
  const desktopFullscreenLaunchRef = React.useRef<{ scope: string; streamId: string } | null>(null);
  React.useEffect(() => {
    if (new URLSearchParams(window.location.search).get('desktopFullscreen') !== '1') return;
    const launchScope = `${window.location.pathname}:${participantDesktopScope}`;
    if (!compactDesktopStream) return;
    const previous = desktopFullscreenLaunchRef.current;
    if (previous?.scope === launchScope) {
      // A placeholder can be replaced by its live stream after the initial link
      // opens. Carry expansion to that exact replacement, while leaving an
      // explicitly closed view closed.
      if (fullscreenLiveStreamId === previous.streamId &&
          compactDesktopStream.streamId !== previous.streamId) {
        desktopFullscreenLaunchRef.current = { scope: launchScope, streamId: compactDesktopStream.streamId };
        setFocusedLiveStreamId(compactDesktopStream.streamId);
        setFullscreenLiveStreamId(compactDesktopStream.streamId);
      }
      return;
    }
    desktopFullscreenLaunchRef.current = { scope: launchScope, streamId: compactDesktopStream.streamId };
    if (openNativeMobileDesktop(compactDesktopStream)) return;
    setParticipantDesktopOpenScope(participantDesktopScope);
    setFocusedLiveStreamId(compactDesktopStream.streamId);
    setFullscreenLiveStreamId(compactDesktopStream.streamId);
  }, [participantDesktopScope, compactDesktopStream, fullscreenLiveStreamId]);
  const compactDesktopPreview =
    chatDesktopParticipants.participants.length > 0 ? (
      <>
        {chatDesktopParticipants.participants.map(participant => (
          <CollapsedStreamPreview
            key={participant.deviceId}
            sessionId={participant.sessionId}
            streamId={`participant-desktop:${participant.deviceId}`}
            deviceId={participant.deviceId}
            displayName={participant.desktopLabel}
            previewImageSrc={participant.thumbnailUri}
            platform={participant.platform}
            emphasized
            selected={selectedDesktopParticipant?.deviceId === participant.deviceId}
            allowLiveWebRtcPreview={false}
            onExpand={() => {
              const deviceId = participant.deviceId;
              chatDesktopParticipants.selectParticipant(deviceId);
              // A text-only chat may have no registered desktop event yet. Open the
              // existing desktop placeholder directly; the viewer starts the selected
              // device's real stream with its explicit session/device scope.
              openChatDesktopFullscreen();
            }}
          />
        ))}
      </>
    ) : (
      defaultCompactDesktopPreview
    );
  const rightChatPanelOpen = Boolean(
    activeChatSessionId || (pendingSubmission && !pendingSubmission.windowed)
  );
  React.useEffect(() => {
    if (!activeChatSessionId || routeView !== 'chat') return;
    const frame = window.requestAnimationFrame(() => {
      chatDrawerElementRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeChatSessionId, routeView]);
  const handleChatPanelResizePointerDown = React.useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (typeof window === 'undefined' || !rightChatPanelOpen) return;
      const frameElement = event.currentTarget.closest('.aglit-new-chat-desktop-frame');
      if (!(frameElement instanceof HTMLElement)) return;

      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      const frameRect = frameElement.getBoundingClientRect();
      const maxPanelWidth = Math.max(
        NEW_CHAT_PANEL_MIN_WIDTH_PX,
        Math.min(NEW_CHAT_PANEL_MAX_WIDTH_PX, frameRect.width - 360)
      );
      const previousCursor = document.body.style.cursor;
      const previousUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const setWidthFromClientX = (clientX: number) => {
        const rawWidth = frameRect.right - clientX;
        setChatPanelWidth(Math.min(maxPanelWidth, Math.max(NEW_CHAT_PANEL_MIN_WIDTH_PX, rawWidth)));
      };
      const handlePointerMove = (moveEvent: PointerEvent) => {
        setWidthFromClientX(moveEvent.clientX);
      };
      const handlePointerUp = () => {
        document.body.style.cursor = previousCursor;
        document.body.style.userSelect = previousUserSelect;
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerUp);
      };

      setWidthFromClientX(event.clientX);
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp, { once: true });
      window.addEventListener('pointercancel', handlePointerUp, { once: true });
    },
    [rightChatPanelOpen]
  );
  const closeActiveChatPanel = React.useCallback(() => {
    if (activeRouteSessionId && liveStreams.length > 0) {
      setPreservedStreamSessionId(activeRouteSessionId);
    }
    setChatsDrawerOpen(false);
    pushRemoteRoute({
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      employeeId: routeChatEmployeeId || employeeId,
    });
    setCurrentView('new-chat');
  }, [
    activeRouteSessionId,
    employeeId,
    liveStreams.length,
    pushRemoteRoute,
    routeChatEmployeeId,
    setCurrentView,
  ]);
  const handleOpenNewChatPage = React.useCallback(
    (openEmptyChat = true) => {
      if (activeChatSessionId) {
        if (activeChatEmployeeId && typeof window !== 'undefined' && isFloatingChatViewport(window)) {
          const conversationRecord =
            effectiveRemoteDeviceId && effectiveRemoteWorkspaceTaskScopeId
              ? selectEmployeeConversation(
                  useSessionConversationStore.getState().conversations,
                  activeChatSessionId,
                  {
                    deviceId: effectiveRemoteDeviceId,
                  }
                )
              : useSessionConversationStore.getState().getConversation(activeChatSessionId);
          const taskId = resolveSessionTaskId(conversationRecord) || null;
          const title = resolveMiniChatTitle(
            conversationRecord?.title,
            conversationRecord?.sessionContext,
            { taskId }
          );
          openMiniChat({
            sessionId: activeChatSessionId,
            employeeId: activeChatEmployeeId,
            title: title.title,
            hasExplicitTitle: title.hasExplicitTitle,
            participants: [{ id: activeChatEmployeeId, name: agentDisplayName }],
            taskId,
            deviceId: effectiveRemoteDeviceId,
            returnView: 'new-chat',
          });
        }
        closeActiveChatPanel();
      }
      if (openEmptyChat && shouldOpenNewChatAsMiniChat()) {
        if (newMiniChatPromiseRef.current) {
          return;
        }
        if (
          !beginSubmission({
            message: '',
            attachmentNames: [],
            windowed: true,
            agentName: resolveLaunchedAgentName(
              workspaceLaunchEmployeeId || sessionLaunchEmployeeId || employeeId
            ),
          })
        ) {
          return;
        }
        const promise = createSession({ focus: false })
          .then(nextSessionId => {
            const nextEmployeeId =
              createdSessionEmployeeIdsRef.current[nextSessionId] ||
              workspaceLaunchEmployeeId ||
              sessionLaunchEmployeeId ||
              employeeId;
            openLaunchedTextChat(nextSessionId, nextEmployeeId);
            hideSubmission();
          })
          .catch(error => {
            console.error('[NewChatPage] Failed to open empty mini chat:', error);
            showError('Failed to start a new mini chat.');
          })
          .finally(() => {
            newMiniChatPromiseRef.current = null;
            endSubmission();
          });
        newMiniChatPromiseRef.current = promise;
        return;
      }
      pushRemoteRoute({
        ...buildRemoteChatReturnRoute({
          employeeId: activeChatEmployeeId || routeChatEmployeeId || employeeId,
          deviceId: effectiveRemoteDeviceId,
        }),
        mode: 'text',
      });
      setCurrentView('new-chat');
    },
    [
      activeChatEmployeeId,
      activeChatSessionId,
      employeeId,
      agentDisplayName,
      closeActiveChatPanel,
      createSession,
      beginSubmission,
      hideSubmission,
      endSubmission,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      openLaunchedTextChat,
      openMiniChat,
      pushRemoteRoute,
      resolveLaunchedAgentName,
      routeChatEmployeeId,
      sessionLaunchEmployeeId,
      setCurrentView,
      shouldOpenNewChatAsMiniChat,
      showError,
      workspaceLaunchEmployeeId,
    ]
  );
  const handleOpenTasksPage = React.useCallback(() => {
    setChatsDrawerOpen(false);
    if (activeRouteSessionId && liveStreams.length > 0) {
      setPreservedStreamSessionId(activeRouteSessionId);
    }
    pushRemoteRoute({
      view: 'tasks',
      sessionId: null,
      mode: 'text',
      employeeId: taskReturnScope?.employeeId || routeChatEmployeeId || employeeId,
      ...(taskReturnScope
        ? {
            deviceId: taskReturnScope.deviceId,
            sessionInitEmployeeId: taskReturnScope.employeeId,
          }
        : {}),
    });
    setCurrentView('tasks');
  }, [
    activeRouteSessionId,
    employeeId,
    liveStreams.length,
    pushRemoteRoute,
    routeChatEmployeeId,
    setCurrentView,
    taskReturnScope,
  ]);

  React.useEffect(() => {
    if (process.env.NODE_ENV === 'production' || typeof window === 'undefined') {
      return;
    }
    (window as any).__AGLIT_REMOTE_NEW_CHAT_DEBUG__ = {
      canSend,
      draft,
      draftSessionId,
      queuedMessageCount: queuedMessages.length,
      pendingAttachment: Boolean(pendingAttachment),
      isRemoteScopedPage,
      forcedReferenceId,
      selectedWorkspaceId: selectedWorkspace.id,
      selectedWorkspaceKind: isDefaultSelectedWorkspace ? 'default' : 'managed',
      selectedWorkspaceReferenceId: !isDefaultSelectedWorkspace ? selectedWorkspace.id : null,
      handleSubmit: () => {
        void handleSubmit();
      },
    };
    return () => {
      const current = (window as any).__AGLIT_REMOTE_NEW_CHAT_DEBUG__;
      if (current?.handleSubmit) {
        delete (window as any).__AGLIT_REMOTE_NEW_CHAT_DEBUG__;
      }
    };
  }, [
    canSend,
    draft,
    draftSessionId,
    forcedReferenceId,
    handleSubmit,
    isRemoteScopedPage,
    pendingAttachment,
    queuedMessages.length,
    selectedWorkspace,
  ]);

  const remoteWorkspaceHeaderSelector = (
    <RemoteEmployeeSelector
      devices={headerSelectorDevices}
      selectedDeviceId={headerSelectorSelectedDeviceId}
      onRefreshDevices={onRefreshRemoteHeaderDevices ?? undefined}
      onSelectDevice={deviceId => {
        if (onSelectRemoteHeaderDevice) {
          navigateHeaderSelectorDevice(deviceId, { routeManagedByBootstrap: true });
          onSelectRemoteHeaderDevice(deviceId);
          return;
        }
        navigateHeaderSelectorDevice(deviceId);
      }}
      onDeleteDevice={deviceId => {
        if (!onDeleteRemoteHeaderDevice) throw Error('Employee removal is unavailable');
        return onDeleteRemoteHeaderDevice(deviceId);
      }}
      workspaces={headerSelectorWorkspaces}
      onRefresh={refreshHeaderWorkspaces}
      refreshing={refreshingWorkspaces}
      workspaceDeviceLabels={workspaceDeviceLabels}
      workspaceDeviceDescriptions={workspaceDeviceDescriptions}
      workspaceDeviceEmails={workspaceDeviceEmails}
      devicePreviewSrcs={devicePreviewSrcs}
      deferOpenUntilOptionsReady={headerSelectorOptionsPending}
      selectionPending={employeeConnectionPending}
      onOpenAgentSettings={target => {
        if (target.device && target.device.deviceId !== headerSelectorSelectedDeviceId) {
          if (onSelectRemoteHeaderDevice) {
            navigateHeaderSelectorDevice(target.device.deviceId, { routeManagedByBootstrap: true });
            onSelectRemoteHeaderDevice(target.device.deviceId);
          } else navigateHeaderSelectorDevice(target.device.deviceId);
        }
        openAgentConfigForTarget({
          employeeId: target.employeeId,
          agentName: target.agentName,
          device: useLocalDesktopTransport && target.device?.deviceId === headerSelectorSelectedDeviceId ? undefined : target.device,
        });
      }}
    />
  );

  const handleRecentEmployeeSelect = (deviceId: string) => {
    if (onSelectRemoteHeaderDevice) {
      navigateHeaderSelectorDevice(deviceId, { routeManagedByBootstrap: true });
      onSelectRemoteHeaderDevice(deviceId);
    } else {
      navigateHeaderSelectorDevice(deviceId);
    }
    setChatsDrawerOpen(false);
  };

  if (isRouteDeviceUnavailable) {
    return (
      <div
        className={`aglit-new-chat-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950 ${themeSurfaceClassName}`}
        style={usesWindowsDragRegions ? undefined : { WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
        <div className="aglit-new-chat-main-shell relative z-20 flex h-full min-h-0 w-full flex-col px-2 pb-2 pt-2 sm:px-7 sm:pb-7 sm:pt-4">
          <RemoteWorkspaceHeader
            selector={remoteWorkspaceHeaderSelector}
            recentChatDeviceId={runtimeDeviceId}
            chatsOpen={chatsDrawerOpen}
            chatsPanel={
              <RecentConversationsPanel
                hideHeader={true}
                employeeStreams={headerSelectorDevices}
                selectedEmployeeDeviceId={runtimeDeviceId}
                onEmployeeSelect={handleRecentEmployeeSelect}
                onConversationClick={summary => handleRecentConversationClick(summary)}
              />
            }
            tasksOpen={false}
            showChatToggle={true}
            todoCount={queuedPendingCount}
            chatMode={rightChatPanelOpen ? 'existing' : 'new'}
            onToggleChats={() => setChatsDrawerOpen(open => !open)}
            onToggleTasks={handleOpenTasksPage}
            tasksHref={tasksHref}
            brandHref={newChatHref}
            onBrandClick={() => handleOpenNewChatPage(false)}
            onNewChat={handleOpenNewChatPage}
            newChatHref={newChatHref}
          />
          <div className="mx-auto flex w-full max-w-[560px] flex-1 items-center justify-center px-4">
            <div
              className="w-full rounded-3xl border border-neutral-200 bg-white/95 p-7 text-center shadow-xl"
              role="alert"
            >
              <div className="text-xs font-semibold uppercase tracking-[0.18em] text-neutral-500">
                Device unavailable
              </div>
              <h1 className="mt-3 text-2xl font-semibold text-neutral-950">
                {hasConcreteChatRoute ? 'This conversation' : 'This workspace'} is still tied to{' '}
                {routeDeviceId || 'the selected device'}
              </h1>
              <p className="mt-3 text-sm leading-6 text-neutral-600">
                {remoteBootstrapError ||
                  'The connection could not finish. Retry when the computer is available.'}
              </p>
              <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
                <button
                  type="button"
                  className="rounded-full bg-neutral-950 px-5 py-3 text-sm font-semibold text-white"
                  onClick={() => {
                    if (onRetryRemoteBootstrap) {
                      onRetryRemoteBootstrap();
                      return;
                    }
                    void onRefreshRemoteHeaderDevices?.();
                  }}
                >
                  Retry device
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (selectedEmployeeRepairNeeded && !hasConcreteChatRoute) {
    return (
      <div
        className={`aglit-new-chat-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950 ${themeSurfaceClassName}`}
        style={usesWindowsDragRegions ? undefined : { WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
        <div className="aglit-new-chat-main-shell relative z-20 flex h-full min-h-0 w-full flex-col px-2 pb-2 pt-2 sm:px-7 sm:pb-7 sm:pt-4">
          <RemoteWorkspaceHeader
            selector={remoteWorkspaceHeaderSelector}
            recentChatDeviceId={runtimeDeviceId}
            chatsOpen={chatsDrawerOpen}
            chatsPanel={
              <RecentConversationsPanel
                hideHeader={true}
                employeeStreams={headerSelectorDevices}
                selectedEmployeeDeviceId={runtimeDeviceId}
                onEmployeeSelect={handleRecentEmployeeSelect}
                onConversationClick={summary => handleRecentConversationClick(summary)}
              />
            }
            tasksOpen={false}
            showChatToggle={true}
            todoCount={queuedPendingCount}
            chatMode={rightChatPanelOpen ? 'existing' : 'new'}
            onToggleChats={() => setChatsDrawerOpen(open => !open)}
            onToggleTasks={handleOpenTasksPage}
            tasksHref={tasksHref}
            brandHref={newChatHref}
            onBrandClick={() => handleOpenNewChatPage(false)}
            onNewChat={handleOpenNewChatPage}
            newChatHref={newChatHref}
          />
          <div className="mx-auto flex w-full max-w-[560px] flex-1 items-center justify-center px-4">
            <div
              className="w-full rounded-3xl border border-amber-200 bg-white/95 p-7 text-center shadow-xl"
              role="alert"
            >
              <div className="text-xs font-semibold uppercase tracking-[0.18em] text-amber-700">
                Selected employee needs repair
              </div>
              <h1 className="mt-3 text-2xl font-semibold text-neutral-950">
                {selectedAssistantId} is not available in this workspace
              </h1>
              <p className="mt-3 text-sm leading-6 text-neutral-600">
                The app kept your selected employee instead of switching to a different one. Retry
                after the device finishes syncing, or explicitly use this workspace&apos;s primary
                employee.
              </p>
              <div className="mt-6 flex flex-col justify-center gap-3 sm:flex-row">
                <button
                  type="button"
                  className="rounded-full bg-neutral-950 px-5 py-3 text-sm font-semibold text-white"
                  onClick={() => {
                    void refreshAgents();
                    void refreshWorkspaces();
                  }}
                >
                  Retry selected employee
                </button>
                <button
                  type="button"
                  className="rounded-full border border-neutral-300 bg-white px-5 py-3 text-sm font-semibold text-neutral-900"
                  onClick={() => {
                    setSelectedAssistantId(primaryAssistantId);
                    replaceRemoteRoute({
                      employeeId: primaryAssistantId,
                      sessionInitEmployeeId: primaryAssistantId,
                    });
                  }}
                >
                  Use workspace primary
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`aglit-new-chat-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950 ${themeSurfaceClassName} ${
        isRemoteLaunchedDesktopView ? 'is-remote-launched-desktop' : ''
      }`}
      style={usesWindowsDragRegions ? undefined : { WebkitAppRegion: 'no-drag' } as React.CSSProperties}
    >
      <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
      <div
        className={`aglit-new-chat-main-shell relative z-20 flex h-full min-h-0 w-full flex-col ${
          fullscreenLiveStreamId
            ? 'p-0'
            : 'aglit-new-chat-main-shell-padded px-2 pt-2 sm:px-7 sm:pt-4'
        } ${vmDisplayVisible && isRemoteLaunchedDesktopView ? 'is-remote-launched-desktop' : ''}`}
      >
        {!isRemoteLaunchedDesktopView && !fullscreenLiveStreamId ? (
          <RemoteWorkspaceHeader
            selector={remoteWorkspaceHeaderSelector}
            recentChatDeviceId={runtimeDeviceId}
            chatsOpen={chatsDrawerOpen}
            chatsPanel={
              <RecentConversationsPanel
                hideHeader={true}
                employeeStreams={headerSelectorDevices}
                selectedEmployeeDeviceId={runtimeDeviceId}
                onEmployeeSelect={handleRecentEmployeeSelect}
                onConversationClick={summary => handleRecentConversationClick(summary)}
              />
            }
            tasksOpen={false}
            showChatToggle={true}
            todoCount={queuedPendingCount}
            chatMode={rightChatPanelOpen ? 'existing' : 'new'}
            onToggleChats={() => {
              setChatsDrawerOpen(open => !open);
            }}
            onToggleTasks={handleOpenTasksPage}
            tasksHref={tasksHref}
            brandHref={newChatHref}
            onBrandClick={() => handleOpenNewChatPage(false)}
            onNewChat={handleOpenNewChatPage}
            newChatHref={newChatHref}
          />
        ) : null}

        <main
          className={`relative min-h-0 flex-1 ${
            (vmDisplayVisible && isRemoteLaunchedDesktopView) || fullscreenLiveStreamId ? 'p-0' : 'pb-0 pt-3 sm:pt-4'
          }`}
        >
            <section
              data-aglit-mobile-stream-surface="true"
              className={`aglit-new-chat-desktop-frame ${isMobileNativeRuntimeView() ? 'is-native-mini-computer' : ''} relative flex h-full min-h-0 flex-col overflow-hidden rounded-[12px] border-0 bg-white sm:rounded-[20px] ${
                rightChatPanelOpen
                  ? `is-chat-open${showConversationTextOnly || pendingSubmission ? ' is-chat-only' : ''}`
                  : ''
              } ${
                fullscreenLiveStreamId ? 'is-stream-fullscreen' : ''
              } ${showVmStreamStage && (hasPrimaryStreamStageSurface || participantPrimaryStream) && !showConversationTextOnly ? 'has-stream-surface has-mobile-stream' : ''} ${
                embeddedLiveStreamExpanded ? 'is-mobile-stream-expanded' : ''
              } ${vmDisplayVisible && isRemoteLaunchedDesktopView ? 'is-remote-launched-desktop' : ''}`}
              style={
                {
                  '--aglit-new-chat-panel-width': `${chatPanelWidth}px`,
                  viewTransitionName: activeChatSessionId
                    ? chatPresentationTransitionName(activeChatIdentityKey!)
                    : undefined,
                } as React.CSSProperties
              }
            >
              {activeChatSessionId && shouldShowConcreteChatRuntimeLoading ? (
                <div
                  className="pointer-events-none absolute inset-0 z-40 flex h-full min-h-0 bg-transparent"
                  role="status"
                  aria-live="polite"
                >
                  {localSubmittedTurn ? (
                    <NewChatSubmissionPreview submission={localSubmittedTurn} />
                  ) : (
                    <RemoteWorkspaceLoadingState
                    />
                  )}
                </div>
              ) : null}
              {showVmStreamStage && <div
                ref={streamStageElementRef}
                className={`aglit-new-chat-stream-stage ${rightChatPanelOpen ? 'is-chat-open' : ''} ${employeeConnectionPending ? 'is-employee-connecting' : ''}`}
                data-stream-count={streamStageStreams.length}
                data-avatar-monitor-placement={avatarMonitorTarget ? true : undefined}
                inert={employeeConnectionPending || Boolean(avatarMonitorTarget)}
                aria-busy={employeeConnectionPending || undefined}
              >
                {employeeConnectionPending && (
                  <div className="pointer-events-none absolute inset-0 z-10 flex h-full min-h-0 w-full bg-white" aria-busy="true" aria-label={`Connecting to ${selectedEmployeeDisplayName}`}>
                    <EmployeeStreamThumbnail
                      src={devicePreviewSrcs[headerSelectorSelectedDeviceId]}
                      platform={headerSelectorDevices.find(device => device.deviceId === headerSelectorSelectedDeviceId)?.platform}
                      displayName={selectedEmployeeDisplayName}
                      className="h-full w-full overflow-hidden rounded-none"
                    />
                  </div>
                )}
                <div className={`h-full min-h-0 w-full ${employeeConnectionPending ? 'invisible pointer-events-none' : ''}`} aria-hidden={employeeConnectionPending || undefined}>
                  <AssignedDeviceSelectorHostContext.Provider value={deviceSelectorHost}>
                    <NewChatFocusedStreamStage
                      avatarMonitorActive={Boolean(avatarMonitorTarget)}
                      connectionPending={employeeConnectionPending}
                      primaryStream={participantPrimaryStream}
                      employeeId={focusedEmployeeDesktop?.employeeId ?? employeeId}
                      streamControlSessionId={
                        focusedEmployeeDesktop?.sessionId ??
                        (isRemoteScopedRoute
                          ? streamOnlySessionId
                          : (streamStagePrimaryStream?.sessionId ??
                            preservedStreamSessionId ??
                            streamOnlySessionId))
                      }
                      primaryConfiguredStream={streamStagePrimaryConfiguredStream}
                      primaryLaunchState={streamStagePrimaryLaunchState}
                      primaryLaunchMessage={desktopStreamStartMessage}
                      chatOpen={rightChatPanelOpen}
                      attachmentSessionId={attachmentSessionId}
                      attachmentStorageKey={attachmentKey}
                      fullscreenLiveStreamId={fullscreenLiveStreamId}
                      deviceId={useLocalDesktopTransport ? undefined : focusedEmployeeDesktop?.deviceId ?? runtimeDeviceId}
                      employeeName={
                        focusedEmployeeDesktop?.displayName ??
                        selectedAssistant?.name ??
                        selectedAssistantId
                      }
                      failureSessionId={
                        concreteRouteSessionId ??
                        draftSessionId ??
                        streamOnlySessionId ??
                        (attachmentSessionId !== PENDING_NEW_CHAT_SESSION_KEY
                          ? attachmentSessionId
                          : null)
                      }
                      allStreams={streamStageAvailableStreams}
                      onToggleFullscreen={handleToggleLiveStreamFullscreen}
                      onClose={() => {
                        setParticipantDesktopOpenScope(null);
                        if (participantDesktopOpen) {
                          setFocusedLiveStreamId(null);
                          setFullscreenLiveStreamId(null);
                        } else {
                          handleCloseEmbeddedLiveStream();
                        }
                      }}
                      onOpenStream={handleOpenStreamFromStage}
                      onOpenComputer={handleOpenComputerFromStreamStage}
                      isDemoComputer={primaryStreamIsDemoComputer}
                      onAskMillyAboutHiring={handleAskMillyAboutHiring}
                      onRetry={() => {
                        if (participantDesktopOpen && participantPrimaryStream?.sessionId) {
                          requestWebRtcRetryForStream(
                            getWebRtcLiveStreamKey(
                              participantPrimaryStream.sessionId,
                              participantPrimaryStream.streamId
                            )
                          );
                          return;
                        }
                        if (!streamStagePrimaryConfiguredStream) {
                          return;
                        }
                        void handleConfiguredStreamAction(streamStagePrimaryConfiguredStream, {
                          focusStream: true,
                          suppressErrorToast: true,
                        });
                      }}
                    />
                  </AssignedDeviceSelectorHostContext.Provider>
                </div>
                {participantPrimaryStream ? (
                  <button
                    type="button"
                    className="aglit-new-chat-mobile-stream-exit absolute left-3 top-3 z-[95] hidden h-10 w-10 items-center justify-center rounded-full border border-white/25 bg-black/70 text-white shadow-[0_12px_34px_-18px_rgba(0,0,0,0.9)] backdrop-blur transition hover:bg-black/82 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
                    aria-label="Exit live stream"
                    onClick={() => {
                      setParticipantDesktopOpenScope(null);
                      setFocusedLiveStreamId(null);
                      setFullscreenLiveStreamId(null);
                    }}
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : null}

                {demoDeviceHint || emailTriggerHint ? (
                  <div className="absolute left-4 top-4 z-20 flex items-center gap-2">
                    {demoDeviceHint ? (
                      <span className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-amber-200 bg-white/70 text-amber-600 shadow-sm backdrop-blur">
                        <AlertTriangle className="h-3.5 w-3.5" />
                      </span>
                    ) : null}
                    {emailTriggerHint ? (
                      <a
                        href={`mailto:${emailTriggerMailboxes[0]}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-neutral-200 bg-white/70 text-neutral-700 shadow-sm backdrop-blur transition hover:bg-white"
                        aria-label={`Email ${agentDisplayName}`}
                      >
                        <Mail className="h-3.5 w-3.5" />
                      </a>
                    ) : null}
                  </div>
                ) : null}
              </div>}

              {!activeChatSessionId &&
              !pendingSubmission &&
              !isRemoteLaunchedDesktopView &&
              !fullscreenLiveStreamId ? (
                <div className="aglit-new-chat-composer-dock pointer-events-none z-20 flex w-full flex-col items-center gap-2 px-4">
                  {desktopBrowserShortcutKey && isPrimaryStreamStageLoading ? (
                    <p className="aglit-new-chat-shortcut-hint text-center text-[12px] font-medium leading-5 text-neutral-500">
                      For OS-level keyboard shortcuts, hold{' '}
                      <kbd className="inline-flex items-center gap-1 rounded border border-neutral-300 bg-white px-1.5 py-0.5 font-semibold text-neutral-700 shadow-sm">
                        {desktopBrowserShortcutKey.passthroughKey === 'fn' ? (
                          <Globe2 className="h-3 w-3" aria-hidden="true" />
                        ) : null}
                        {desktopBrowserShortcutKey.passthroughKey}
                      </kbd>{' '}
                      while using the shortcut.
                    </p>
                  ) : null}
                  <div className="aglit-new-chat-composer-surface pointer-events-auto mx-auto w-full max-w-[960px]">
                    <NewChatProjectCard
                      deviceSelectorHostRef={setDeviceSelectorHost}
                      key={projectScopeKey}
                      employeeId={workspaceLaunchEmployeeId || sessionLaunchEmployeeId || employeeId}
                      teamId={selectedWorkspace.teamId || undefined}
                      teamName={selectedWorkspace.label}
                      value={projectDirectoryPreference}
                      projects={registeredProjects}
                      preferenceError={projectPreferenceError}
                      onAvailabilityChange={reportProjectAvailability}
                      disabled={launchingText || launchingVoice || initializingSession || employeeConnectionPending}
                      onSelect={selectProjectDirectory}
                      onOpenChange={setProjectPickerOpen}
                    />
                    <NewChatComposer
                      employeeId={sessionLaunchEmployeeId || employeeId}
                      agentDisplayName={agentDisplayName}
                      placeholderText={composerPlaceholder}
                      attachmentSessionId={attachmentSessionId}
                      attachmentStorageKey={attachmentKey}
                      draft={draft}
                      onDraftChange={setDraft}
                      onSubmit={(draftOverride?: string) => {
                        void handleSubmit(draftOverride);
                      }}
                      onStartVoice={transcript => {
                        void handleStartVoice(transcript);
                      }}
                      launchingText={launchingText}
                      launchingVoice={launchingVoice}
                      initializingSession={initializingSession}
                      connectionPending={employeeConnectionPending}
                      activeSessionLaunch={draftSessionRunActive}
                      canSend={canSend}
                      voiceAvailable={composerVoiceAvailable}
                      autoFocus={isChatPageActive && !chatsDrawerOpen && !rightChatPanelOpen && !projectPickerOpen}
                    />
                  </div>
                </div>
              ) : null}

              <aside
                ref={chatDrawerElementRef}
                className={`aglit-new-chat-drawer absolute inset-0 z-30 h-full w-full rounded-[12px] border-0 bg-white shadow-none sm:rounded-[20px] ${
                  rightChatPanelOpen ? 'transition-all duration-300 ease-out' : ''
                } ${
                  rightChatPanelOpen
                    ? 'translate-x-0 opacity-100'
                    : 'pointer-events-none translate-x-[calc(100%+2rem)] opacity-0'
                }`}
                aria-hidden={!rightChatPanelOpen}
              >
                {rightChatPanelOpen ? (
                  <button
                    type="button"
                    className="aglit-new-chat-panel-resize-handle absolute -left-2 top-5 z-40 h-[calc(100%-2.5rem)] w-4 cursor-col-resize rounded-full text-transparent outline-none transition focus-visible:ring-2 focus-visible:ring-neutral-900/20"
                    aria-label="Resize chat panel"
                    onPointerDown={handleChatPanelResizePointerDown}
                  >
                    Resize chat panel
                  </button>
                ) : null}
                {activeChatSessionId ? (
                  <React.Suspense fallback={localSubmittedTurn ? <NewChatSubmissionPreview submission={localSubmittedTurn} /> : pendingSubmission ? <NewChatSubmissionPreview submission={pendingSubmission} /> : null}><RemoteChatPage
                    key={activeChatIdentityKey}
                    localSubmissionPreview={localSubmittedTurn ? (
                      <NewChatSubmissionPreview submission={localSubmittedTurn} />
                    ) : undefined}
                    onLocalSubmissionResolved={localSubmittedTurn
                      ? () => releaseSubmissionHandoff(localSubmittedTurn)
                      : undefined}
                    initialSurface={isCompactStreamViewport ? undefined : 'desktop'}
                    publicStreamSessionIdOverride={
                      preservedStreamSessionId ??
                      latestDesktopStreamSessionId ??
                      streamOnlySessionId
                    }
                    embeddedPanel={true}
                    onAvatarMonitorTargetChange={setAvatarMonitorTarget}
                    additionalStreamPreview={compactDesktopPreview ?? undefined}
                    onRequestStreamSelect={openChatDesktopFullscreen}
                    chatParticipants={chatDesktopParticipants.participants.map(participant => ({
                      id: participant.employeeId,
                      name: participant.displayName,
                      isActive: participant.isActive,
                    }))}
                    onEmbeddedClose={closeActiveChatPanel}
                  /></React.Suspense>
                ) : pendingSubmission && !pendingSubmission.windowed ? (
                  <NewChatSubmissionPreview submission={pendingSubmission} />
                ) : null}
              </aside>
              {pendingSubmission?.windowed ? (
                <NewChatSubmissionWindow submission={pendingSubmission} />
              ) : null}
            </section>
        </main>
      </div>
      {inlineVoiceSession ? (
        <div className="fixed inset-0 z-50 bg-slate-950">
          <React.Suspense fallback={<div className="flex h-full items-center justify-center"><div className="aglit-remote-loading-mark" aria-label="Loading Aglit" /></div>}><ChatDialog
            isOpen={true}
            onClose={() => setInlineVoiceSession(null)}
            employeeId={inlineVoiceSession.employeeId}
            sessionId={inlineVoiceSession.sessionId}
            mode="voice"
            allowSessionActions={true}
            useOverlayChrome={false}
            useCardChrome={false}
            containerClassName="flex h-full min-h-0 bg-slate-950"
            layout="public"
            allowAgentNavigation={false}
            headerVariant="publicChat"
            voiceInputModeOverride="voice"
            allowAppCapture={true}
          /></React.Suspense>
        </div>
      ) : null}

      {todoDialogOpen || todoDialogMounted ? <React.Suspense fallback={null}><TodoListDialog
        isOpen={todoDialogOpen}
        onClose={() => setTodoDialogOpen(false)}
        todos={queuedMessages}
        sessionId={todoSessionId}
        onAddTodo={content => {
          void handleAddTodo(content);
        }}
        onCancelTodo={todoId => {
          void handleCancelTodo(todoId);
        }}
        onMarkTodoDone={todoId => {
          void handleMarkTodoDone(todoId);
        }}
      /></React.Suspense> : null}
    </div>
  );
});
