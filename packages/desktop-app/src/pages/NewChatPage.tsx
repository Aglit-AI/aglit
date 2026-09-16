import { typedApi } from '@/api/desktop-api';
import type { AglitCardRailItem } from '@/components/aglit/AglitCardRail';
import type { RemoteHeaderDeviceOption } from '@/components/aglit/RemoteDeviceSelector';
import { RemoteWorkspaceDeviceSelector } from '@/components/aglit/RemoteWorkspaceDeviceSelector';
import { RemoteWorkspaceHeader } from '@/components/aglit/RemoteWorkspaceHeader';
import { RemoteWorkspaceLoadingState } from '@/components/aglit/RemoteWorkspaceLoadingState';
import {
  type AglitWorkspaceDefaultStream,
  type AglitWorkspaceStartStream,
  isDefaultWorkspace,
  normalizePrimaryAssistantAgentId,
  resolveWorkspaceCanonicalId,
} from '@/components/aglit/aglitWorkspaceModel';
import { type AttachmentPayload, ROOT_AGENT_ID } from '@/components/chat/dialog/types';
import { useLiveStreams } from '@/components/chat/dialog/useLiveStreams';
import { CollapsedStreamPreview } from '@/components/chat/live-stream/CollapsedStreamPreview';
import { LiveStreamWindow } from '@/components/chat/live-stream/LiveStreamWindow';
import {
  useAssignedStreamDevices,
  useDeviceDesktopAgentId,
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
  SKETCH_APP_ID,
  SKETCH_APP_NAME,
  SKETCH_WINDOW_NAME,
  createSketchCanvasId,
} from '@/components/chat/sketch/sketchConstants';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import {
  buildRemoteAccessViewPath,
  getPublicChatAuthSessionId,
  getRemoteDeviceId,
  getRemoteSessionClientId,
  getRemoteSessionId,
  getRemoteSessionToken,
  isRemoteAccessAuthReady,
  resolveWorkspaceIconUrl,
  setRemoteUserEmail,
} from '@/config/api';
import { isElectronDesktopContext } from '@/config/app-execution-context';
import { matchRemoteRoute } from '@/config/remote-route-paths';
import { useActiveSessionsStream } from '@/hooks/useActiveSessionsStream';
import { useDocumentVisibility } from '@/hooks/useDocumentVisibility';
import { useHomePersonalization } from '@/hooks/useHomePersonalization';
import { useIntervalRotation } from '@/hooks/useIntervalRotation';
import { type Task as UITask, useRunTask, useTasks, useUpdateTask } from '@/hooks/useTasks';
import { useWorkspace } from '@/hooks/useWorkspace';
import { useWorkspaceBranding, useWorkspaceThemeStyle } from '@/hooks/useWorkspaceBranding';
import { useWorkspaceReferenceResources } from '@/hooks/useWorkspaceReferenceResources';
import { MYRA_PERSONALIZATION_AGENT_ID } from '@/personalization/personalization-tasks';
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
  resolveRemoteEmployeeSelection,
} from '@/utils/remoteEmployeeSelection';
import { resolveRemoteWorkspaceScopeId } from '@/utils/remoteWorkspaceScope';

import React from 'react';

import type {
  ExamplePhraseWithTags,
  HomeBackgroundPersonalization,
  HomeMusicPersonalization,
  HomePersonalization,
  HomePersonalizationTheme,
  LiveStream,
  P1ChatConversationSummary,
  Provider,
  SessionConversation,
  SessionTodoItem,
  VisualFrame,
} from '@aglit-ai/types';
import {
  HOME_PERSONALIZATION_SESSION_ID,
  RuntimeApiEndpoint,
  WELL_KNOWN_APP_IDS,
  buildRemoteBrowserRoutePath,
  examplePhrasesToStrings,
  filterExamplePhrasesByTags,
  normalizeExamplePhraseList,
  normalizeSessionProvider,
} from '@aglit-ai/types';
import {
  AlertTriangle,
  Globe2,
  ListTodo,
  Loader2,
  Mail,
  RefreshCw,
  Terminal,
  X,
} from 'lucide-react';

import { type SendMessageAttachmentInput, runtimeAPI } from '../api/runtime-api';
import { RecentConversationsPanel } from '../components/RecentConversationsPanel';
import { ChatDialog } from '../components/chat/dialog/ChatDialog';
import { HomePersonalizationPanel } from '../components/chat/dialog/HomePersonalizationPanel';
import { deriveQueuedTodoPendingCount } from '../components/chat/dialog/todoPendingCount';
import { chatPresentationTransitionName } from '../components/chat/multi-chat/chatPresentationTransition';
import { NewChatComposer } from '../components/chat/new-chat/NewChatComposer';
import {
  type SampledLibraryPhoto,
  buildRandomSuggestionRailItems,
  buildSuggestionFeedBatch,
  sampleLibraryPhotos,
} from '../components/chat/new-chat/newChatSuggestions';
import {
  PENDING_NEW_CHAT_SESSION_KEY,
  normalizeTodos,
} from '../components/chat/new-chat/newChatUtils';
import { TodoListDialog } from '../components/chat/shared/TodoListDialog';
import { isFloatingChatViewport } from '../constants/responsiveLayout';
import {
  p1_browserTools,
  p1_desktopTools,
  p1_livestreamTools,
  p1_terminalTools,
  p1_todoTools,
} from '../generated/tool-client';
import { isSelectedDeviceUnavailableError } from '../hooks/useRemoteAppBootstrap';
import { useRemoteWorkspaceSelection } from '../hooks/useRemoteWorkspaceSelection';
import { useToast } from '../hooks/useToast';
import { RemoteChatPage } from '../pages/RemoteChatPage';
import { useAgentStore } from '../stores/agentStore';
import {
  type PendingAttachmentState,
  normalizePendingAttachments,
  useAttachmentStore,
} from '../stores/attachmentStore';
import { useFocusedLiveStreamStore } from '../stores/focusedLiveStreamStore';
import { useLiveStreamStore } from '../stores/liveStreamStore';
import { usePageStore } from '../stores/pageStore';
import { useProviderSettingsStore } from '../stores/providerSettingsStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteNewChatLaunchStore } from '../stores/remoteNewChatLaunchStore';
import { useRemoteResolvedContextStore } from '../stores/remoteResolvedContextStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useSessionConversationStore } from '../stores/sessionConversationStore';
import { useSessionNavigationStore } from '../stores/sessionNavigationStore';
import { useSessionStreamingStore } from '../stores/sessionStreamingStore';
import {
  type MiniChatDescriptor,
  resolveMiniChatTitle,
  useWebChatDockStore,
} from '../stores/webChatDockStore';
import type { ApiAgent } from '../types/api';
import {
  detectMobileEmbed,
  hasMobileRemoteAuthMaterial,
  persistMobileComposerDraftToNative,
  requestMobileComposerDraftFromNative,
  requestMobileRemoteSessionMaterial,
} from '../utils/mobileEmbed';
import { resolveSessionTaskId } from '../utils/persistedTaskTitle';
import {
  isRemoteScopedLocation,
  navigateToRemoteScopedChatSession,
  readPreferredRemoteChatSurface,
  setPreferredRemoteChatDesktopSnapshot,
  setPreferredRemoteChatSurface,
} from '../utils/remoteScopedNavigation';
import { authenticateRemoteSurface } from '../utils/remoteSurfaceAuthApi';
import { markOptimisticRemoteSessionActive } from '../utils/sessionStreaming';
import { getTaskRunSessionIdFromRunResponse } from '../utils/taskRunSession';

const hasLiveStreamEntries = (streams: Record<string, LiveStream> | null | undefined): boolean =>
  Boolean(streams && Object.keys(streams).length > 0);

const NEW_CHAT_LIVE_STREAM_HYDRATION_TAIL = 8;
const DESKTOP_AUTOSTART_LEASE_TTL_MS = 30_000;
const DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const;
const MOBILE_COMPOSER_DRAFT_STORAGE_PREFIX = 'aglit.mobile.composer-draft.v1';

const buildMobileComposerDraftStorageKey = (
  deviceId: string | null,
  workspaceId: string | null
): string | null => {
  const normalizedDeviceId = deviceId?.trim();
  if (!normalizedDeviceId) {
    return null;
  }
  const normalizedWorkspaceId = workspaceId?.trim() || 'default';
  return `${MOBILE_COMPOSER_DRAFT_STORAGE_PREFIX}:${encodeURIComponent(
    normalizedDeviceId
  )}:${encodeURIComponent(normalizedWorkspaceId)}`;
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
  agentId?: string;
  deviceId: string;
  workspaceId?: string | null;
}): string =>
  // Capture is a physical device/display resource. Agent, workspace, and chat
  // identifiers authorize a request; they must not create distinct publishers
  // or cross-tab start leases for the same screen.
  `aglit:new-chat:desktop-autostart:${deviceId || 'device'}:display-1`;

const getRemoteHeaderDeviceManagedWorkspaceIds = (
  device: RemoteHeaderDeviceOption | null | undefined
): Set<string> => {
  const managedWorkspaces = device?.managedWorkspaces;
  if (!Array.isArray(managedWorkspaces)) {
    return new Set();
  }
  return new Set(
    managedWorkspaces
      .flatMap(workspace => [workspace.workspaceId, workspace.slug])
      .filter(
        (workspaceId): workspaceId is string =>
          typeof workspaceId === 'string' && workspaceId.trim().length > 0
      )
      .map(workspaceId => workspaceId.trim())
  );
};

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
    agentId: stream.agentId ?? null,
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
  agentId?: string | null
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
    agentId: agentId || liveStream.agentId,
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
  agentId: string,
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
    agentId,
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
  agentId,
  workspaceId,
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
  agentId: string;
  workspaceId?: string | null;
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
        agentId,
        hiddenFromConversation: true,
        sessionId,
        source: 'user',
        userHidden: true,
        userInitiated: true,
        ...(workspaceId ? { workspaceId } : {}),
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

const COMPACT_STREAM_STAGE_MAX_WIDTH_PX = 640;

const useCompactStreamViewport = (targetRef: React.RefObject<HTMLElement | null>): boolean => {
  const [isCompact, setIsCompact] = React.useState(false);

  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const update = () => {
      const stage = targetRef.current;
      const frame = stage?.parentElement;
      // Measure the split allocation even when chat-only styling fills the frame;
      // otherwise collapsing the stage would make it wide and immediately reopen it.
      const panelWidth =
        frame?.classList.contains('is-chat-open') && window.innerWidth > 960
          ? parseFloat(getComputedStyle(frame).getPropertyValue('--aglit-new-chat-panel-width')) ||
            380
          : 0;
      const width = frame ? frame.getBoundingClientRect().width - panelWidth : undefined;
      setIsCompact(
        window.innerWidth <= 960 ||
          (typeof width === 'number' && width > 0 && width <= COMPACT_STREAM_STAGE_MAX_WIDTH_PX)
      );
    };
    update();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    if (targetRef.current) {
      observer?.observe(targetRef.current);
    }
    window.addEventListener('resize', update);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [targetRef]);

  return isCompact;
};

type NewChatFocusedStreamStageProps = {
  primaryStream: LiveStream | null;
  streamControlSessionId: string | null;
  agentId?: string | null;
  primaryConfiguredStream: WorkspaceConfiguredStream | null;
  primaryLaunchState?: 'starting' | 'error' | null;
  primaryLaunchMessage?: string | null;
  chatOpen: boolean;
  attachmentSessionId: string | null;
  fullscreenLiveStreamId: string | null;
  workspaceId?: string | null;
  deviceId?: string | null;
  employeeName?: string | null;
  failureSessionId?: string | null;
  allStreams: LiveStream[];
  onToggleFullscreen: (streamId: string) => void;
  onClose: () => void;
  onOpenStream: (targetSessionId: string, streamId: string) => void;
  onOpenComputer: () => void;
  onRetry: () => void;
};

const NewChatFocusedStreamStage = React.memo(function NewChatFocusedStreamStage({
  primaryStream,
  streamControlSessionId,
  agentId,
  primaryConfiguredStream,
  primaryLaunchState,
  primaryLaunchMessage,
  chatOpen,
  attachmentSessionId,
  fullscreenLiveStreamId,
  workspaceId,
  deviceId,
  employeeName,
  failureSessionId,
  allStreams,
  onToggleFullscreen,
  onClose,
  onOpenStream,
  onOpenComputer,
  onRetry,
}: NewChatFocusedStreamStageProps) {
  const normalizedStreamControlSessionId =
    typeof streamControlSessionId === 'string' && streamControlSessionId.trim().length > 0
      ? streamControlSessionId.trim()
      : null;
  const normalizedViewerAgentId =
    typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
  const interactivePrimaryStream = React.useMemo(() => {
    if (!primaryStream) {
      return null;
    }
    const needsSessionOverride = Boolean(
      normalizedStreamControlSessionId &&
      primaryStream.sessionId !== normalizedStreamControlSessionId
    );
    const needsAgentOverride = Boolean(
      normalizedViewerAgentId &&
      !(typeof primaryStream.agentId === 'string' && primaryStream.agentId.trim().length > 0)
    );
    if (!needsSessionOverride && !needsAgentOverride) {
      return primaryStream;
    }
    return {
      ...primaryStream,
      ...(needsSessionOverride ? { sessionId: normalizedStreamControlSessionId! } : {}),
      ...(needsAgentOverride ? { agentId: normalizedViewerAgentId! } : {}),
    };
  }, [normalizedStreamControlSessionId, normalizedViewerAgentId, primaryStream]);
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
      workspaceId: workspaceId ?? null,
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
    workspaceId,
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
    { label: 'Workspace', value: workspaceId?.trim() },
    { label: 'Session', value: failureSessionId?.trim() },
  ].filter((entry): entry is { label: string; value: string } => Boolean(entry.value));
  return (
    <div className="aglit-new-chat-stream-focused-layout">
      {interactivePrimaryStream ? (
        <div className="aglit-new-chat-stream-primary">
          <LiveStreamWindow
            event={interactivePrimaryStream}
            attachmentSessionId={attachmentSessionId ?? undefined}
            signalingSessionId={normalizedStreamControlSessionId ?? undefined}
            deferWebRtc={!normalizedStreamControlSessionId}
            variant="full"
            showControls={true}
            borderless={true}
            interactionBlocked={false}
            suppressInteractionBlockedNotice={false}
            onToggleFullscreen={() => {
              onToggleFullscreen(interactivePrimaryStream.streamId);
            }}
            isFullscreenOverride={fullscreenLiveStreamId === interactivePrimaryStream.streamId}
            fullBleed={true}
            suppressInternalLandscapeRotation={
              fullscreenLiveStreamId !== interactivePrimaryStream.streamId
            }
            showDesktopActionControls={fullscreenLiveStreamId === interactivePrimaryStream.streamId}
            showAppPickerControl={false}
            workspaceId={workspaceId}
            deviceId={deviceId}
            employeeName={employeeName}
            onRetryConnection={onRetry}
            className="h-full overflow-hidden border-0 bg-transparent shadow-none"
            onClose={onClose}
            onOpenStream={onOpenStream}
            availableVisualStreams={allStreams}
            onOpenComputer={onOpenComputer}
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
    previous.primaryStream === next.primaryStream &&
    previous.primaryConfiguredStream === next.primaryConfiguredStream &&
    previous.primaryLaunchState === next.primaryLaunchState &&
    previous.primaryLaunchMessage === next.primaryLaunchMessage &&
    previous.chatOpen === next.chatOpen &&
    previous.attachmentSessionId === next.attachmentSessionId &&
    previous.fullscreenLiveStreamId === next.fullscreenLiveStreamId &&
    previous.workspaceId === next.workspaceId &&
    previous.deviceId === next.deviceId &&
    previous.employeeName === next.employeeName &&
    previous.streamControlSessionId === next.streamControlSessionId &&
    previous.failureSessionId === next.failureSessionId &&
    previous.allStreams === next.allStreams &&
    previous.onToggleFullscreen === next.onToggleFullscreen &&
    previous.onClose === next.onClose &&
    previous.onOpenStream === next.onOpenStream &&
    previous.onOpenComputer === next.onOpenComputer &&
    previous.onRetry === next.onRetry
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

const readTaskPreviewString = (
  record: Record<string, unknown> | null | undefined,
  key: string
): string | undefined =>
  record && typeof record[key] === 'string' && (record[key] as string).trim().length > 0
    ? (record[key] as string).trim()
    : undefined;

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

const getTaskSequenceAgentId = (task: UITask): string | null => {
  const sequenceTool = task.sequence?.tool;
  const agentId = sequenceTool?.config?.agentId;
  return typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
};

const getTaskAssociatedAgentId = (task: UITask): string | null => {
  return getTaskSequenceAgentId(task);
};

const toBaseAgentId = (agentId: string): string => {
  const trimmed = agentId.trim();
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === trimmed.length - 1) {
    return trimmed;
  }
  return trimmed.slice(0, atIndex);
};

const matchesTaskAgentId = (selectedAgentId: string, taskAgentId: string): boolean => {
  const normalizedSelectedAgentId = selectedAgentId.trim();
  const normalizedTaskAgentId = taskAgentId.trim();
  if (!normalizedSelectedAgentId || !normalizedTaskAgentId) {
    return false;
  }
  if (normalizedSelectedAgentId === normalizedTaskAgentId) {
    return true;
  }
  return toBaseAgentId(normalizedSelectedAgentId) === toBaseAgentId(normalizedTaskAgentId);
};

const collectEmailTriggerMailboxes = (
  task: UITask,
  selectedAgentId: string,
  selectedAgentName: string
): string[] => {
  if (task.systemTaskKey === 'default-email-router') {
    return [];
  }
  const taskAgentId = getTaskAssociatedAgentId(task);
  if (taskAgentId && !matchesTaskAgentId(selectedAgentId, taskAgentId)) {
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

const isEmailTriggeredTask = (task: Partial<UITask> & Record<string, unknown>): boolean => {
  if (typeof task.systemTaskKey === 'string' && task.systemTaskKey.includes('email-trigger')) {
    return true;
  }
  if (typeof task.id === 'string' && task.id.trim().endsWith('-email-trigger')) {
    return true;
  }
  const triggers = Array.isArray(task.trigger) ? task.trigger : [];
  return triggers.some(
    trigger => trigger && typeof trigger === 'object' && trigger.type === 'email'
  );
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

const matchesPrimaryAssistantAgentId = (
  expectedAgentId: string,
  agent: Pick<WorkspaceAssistantOption, 'id'>
): boolean => {
  const normalizedExpected = normalizePrimaryAssistantAgentId(expectedAgentId)?.toLowerCase();
  if (!normalizedExpected) {
    return false;
  }

  const normalizedAgentId = normalizePrimaryAssistantAgentId(agent.id)?.toLowerCase();
  return normalizedAgentId === normalizedExpected;
};

const extractTaskPreviewMetadata = (
  task: Record<string, unknown>
): { title?: string; subtitle?: string; imageUrl?: string } => {
  const topLevelPreview =
    task.preview && typeof task.preview === 'object'
      ? (task.preview as Record<string, unknown>)
      : null;
  const sequence =
    task.sequence && typeof task.sequence === 'object'
      ? (task.sequence as Record<string, unknown>)
      : null;
  const tool =
    sequence?.tool && typeof sequence.tool === 'object'
      ? (sequence.tool as Record<string, unknown>)
      : null;
  const config =
    tool?.config && typeof tool.config === 'object'
      ? (tool.config as Record<string, unknown>)
      : null;
  const metadata =
    config?.metadata && typeof config.metadata === 'object'
      ? (config.metadata as Record<string, unknown>)
      : null;
  const preview =
    topLevelPreview ??
    (metadata?.uiPreview && typeof metadata.uiPreview === 'object'
      ? (metadata.uiPreview as Record<string, unknown>)
      : null);

  return {
    title: readTaskPreviewString(preview, 'title'),
    subtitle:
      readTaskPreviewString(preview, 'subtitle') || readTaskPreviewString(preview, 'source'),
    imageUrl: readTaskPreviewString(preview, 'imageUrl'),
  };
};

const isSystemAgent = (agent: { id?: string; categories?: string[] | null | undefined }): boolean =>
  agent.id === ROOT_AGENT_ID ||
  agent.id === MYRA_PERSONALIZATION_AGENT_ID ||
  (agent.categories ?? []).some(category => category === 'System');

const isDefaultWorkspaceOnlyAgent = (
  agent: { id?: string; name?: string | null | undefined },
  isReferenceWorkspace: boolean
): boolean => {
  if (!isReferenceWorkspace) {
    return false;
  }
  return agent.id === ROOT_AGENT_ID;
};

const stripTrailingWorkspaceSuffix = (value: string | null | undefined): string => {
  if (typeof value !== 'string') {
    return '';
  }
  return value.replace(/\s*\([^)]*\)\s*$/, '').trim();
};

const normalizeSessionAgentId = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const collectExamplePhraseStrings = (
  options?: { tagFilter?: string | string[] | null },
  ...sources: unknown[]
): string[] => {
  const phraseEntries: Array<string | ExamplePhraseWithTags> = [];
  for (const source of sources) {
    if (!Array.isArray(source)) {
      continue;
    }
    for (const entry of source) {
      if (typeof entry === 'string') {
        phraseEntries.push(entry);
        continue;
      }
      if (
        entry &&
        typeof entry === 'object' &&
        'phrase' in entry &&
        typeof (entry as { phrase?: unknown }).phrase === 'string'
      ) {
        const typedEntry = entry as { phrase: string; tags?: unknown };
        phraseEntries.push({
          phrase: typedEntry.phrase,
          ...(Array.isArray(typedEntry.tags)
            ? {
                tags: typedEntry.tags.filter((tag): tag is string => typeof tag === 'string'),
              }
            : {}),
        });
      }
    }
  }
  const normalized = normalizeExamplePhraseList(phraseEntries);
  const filtered =
    options?.tagFilter != null
      ? filterExamplePhrasesByTags(normalized, options.tagFilter)
      : normalized;
  return examplePhrasesToStrings(filtered);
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

const resolveProviderOverrideFromPhrase = (
  phrase: string
): 'codex' | 'claude' | 'gemini' | null => {
  const normalized = phrase.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  if (normalized.includes('use codex')) {
    return 'codex';
  }
  if (normalized.includes('use claude')) {
    return 'claude';
  }
  if (normalized.includes('use gemini')) {
    return 'gemini';
  }
  return null;
};

type InstalledProviderCli = 'codex' | 'claude' | 'gemini';

const PROVIDER_CLI_LABELS: Record<InstalledProviderCli, string> = {
  codex: 'Codex',
  claude: 'Claude',
  gemini: 'Gemini',
};

const CLI_WEBSITE_POTATO_PHRASE_TEMPLATES = [
  'Use {provider} to make a website about potatoes, launch the local dev server, and open localhost so I can see it.',
  'Use {provider} to build a potatoes website with a polished homepage, run it locally, and open localhost for preview.',
] as const;

const buildRandomCliPotatoPhrase = (providers: InstalledProviderCli[]): string | null => {
  if (!Array.isArray(providers) || providers.length === 0) {
    return null;
  }
  const provider = providers[Math.floor(Math.random() * providers.length)];
  const template =
    CLI_WEBSITE_POTATO_PHRASE_TEMPLATES[
      Math.floor(Math.random() * CLI_WEBSITE_POTATO_PHRASE_TEMPLATES.length)
    ];
  const label = PROVIDER_CLI_LABELS[provider];
  return template.replace('{provider}', label).trim();
};

const EXCLUDED_SUGGESTION_TASK_TITLES = new Set([
  'continue pending research',
  'continue pending task',
  'continue previous task',
]);

const BANNED_SUGGESTION_TASK_TITLE_PATTERNS = [
  /^play my latest local video$/i,
  /^play a video about the biggest story right now$/i,
  /^play (a |the )?video\b/i,
  /^watch (a |the )?video\b/i,
  /^top headlines$/i,
  /^weather details$/i,
  /biggest story right now/i,
  /latest local video/i,
];

const INITIAL_SUGGESTION_BATCH_COUNT = 2;
const SUGGESTION_BATCH_PHOTO_COUNT = 4;
const MAX_SUGGESTION_RAIL_ITEMS = 36;
const EXAMPLE_PHRASE_ROTATION_INTERVAL_MS = 9000;
const MAX_PLACEHOLDER_EXAMPLE_PHRASE_CHARS = 72;
const MAX_RAIL_EXAMPLE_PHRASE_CHARS = 80;

const REQUEST_STYLE_TASK_KEYWORDS = [
  'brief',
  'digest',
  'summary',
  'recap',
  'update',
  'report',
  'plan',
  'checklist',
  'agenda',
  'timeline',
  'overview',
];

const isVagueSuggestionTaskTitle = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return true;
  }
  if (EXCLUDED_SUGGESTION_TASK_TITLES.has(normalized)) {
    return true;
  }
  if (BANNED_SUGGESTION_TASK_TITLE_PATTERNS.some(pattern => pattern.test(normalized))) {
    return true;
  }
  if (
    /^(play|watch|open)\b/.test(normalized) &&
    !/\b(episode|season|song|album|playlist|mix|track|audiobook|book|libby|pdf|download|spotify|youtube|netflix|hulu|max|prime|disney|podcast)\b/.test(
      normalized
    )
  ) {
    return true;
  }
  return (
    [
      /\bcontinue\b/,
      /\bresume\b/,
      /\bpending\b/,
      /\bprevious\b/,
      /\bfollow[\s-]?up\b/,
      /\bresearch\b/,
      /\btask\b/,
    ].filter(pattern => pattern.test(normalized)).length >= 2
  );
};

const toTaskSuggestionPrompt = (value: string): string | null => {
  const normalized = value.trim().replace(/[.?!]+$/g, '');
  if (!normalized) {
    return null;
  }
  const lower = normalized.toLowerCase();
  if (
    lower.startsWith('get me ') ||
    lower.startsWith('give me ') ||
    lower.startsWith('show me ') ||
    lower.startsWith('create ') ||
    lower.startsWith('make ') ||
    lower.startsWith('summarize ') ||
    lower.startsWith('turn ') ||
    lower.startsWith('listen ')
  ) {
    return normalized.charAt(0).toUpperCase() + normalized.slice(1);
  }
  if (/\btab\b|\bwindow\b|\bagent\b|\bworkflow\b|\btool\b|\bprovider\b|\bgemini\b/.test(lower)) {
    return null;
  }
  if (!REQUEST_STYLE_TASK_KEYWORDS.some(keyword => lower.includes(keyword))) {
    return null;
  }
  if (lower.startsWith('a ') || lower.startsWith('an ') || lower.startsWith('the ')) {
    return `Get me ${lower}`;
  }
  return `Get me a ${lower}`;
};

const inferImageMimeType = (filePath: string): string => {
  const normalized = filePath.toLowerCase();
  if (normalized.endsWith('.png')) {
    return 'image/png';
  }
  if (normalized.endsWith('.webp')) {
    return 'image/webp';
  }
  return 'image/jpeg';
};

const fileNameFromPath = (filePath: string): string => {
  const normalized = filePath.replace(/\\/g, '/');
  const lastSegment = normalized.split('/').pop()?.trim();
  return lastSegment && lastSegment.length > 0 ? lastSegment : 'attachment';
};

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

const toLikelyFileUri = (value: string): string | null => {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (/^file:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('/session-assets/')) {
    return null;
  }
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
    return `file:///${trimmed.replace(/\\/g, '/')}`;
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\\\')) {
    return `file://${trimmed}`;
  }
  return null;
};

const isTaskRailImageUrl = (value: string | undefined): value is string => {
  const trimmed = value?.trim();
  if (!trimmed) {
    return false;
  }
  if (/\/live-streams\/state\.json(?:[?#]|$)/i.test(trimmed)) {
    return false;
  }
  if (/^data:image\//i.test(trimmed)) {
    return trimmed.length <= 32_000;
  }
  if (/\/workspaces\/[^/?#]+\/icon(?:[?#]|$)/i.test(trimmed)) {
    return true;
  }
  return /\.(?:png|jpe?g|webp|gif|svg)(?:[?#]|$)/i.test(trimmed);
};

const resolveTaskRailImageUrl = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  const resolved =
    resolveSessionAssetSrc([trimmed]) ?? (trimmed.startsWith('/') ? `file://${trimmed}` : trimmed);
  return isTaskRailImageUrl(resolved) ? resolved : undefined;
};

const resolveSampledPhotoFetchCandidates = (
  photo: SampledLibraryPhoto,
  agentId: string
): string[] => {
  const output: string[] = [];
  const seen = new Set<string>();
  const pushCandidate = (candidate: string | undefined) => {
    if (!candidate || !candidate.trim()) {
      return;
    }
    const trimmed = candidate.trim();
    const resolved = resolveSessionAssetSrc([trimmed], {
      hostFileContext: {
        agentId,
        sessionId: HOME_PERSONALIZATION_SESSION_ID,
      },
    });
    for (const value of [resolved, trimmed, toLikelyFileUri(trimmed)]) {
      if (!value || seen.has(value)) {
        continue;
      }
      seen.add(value);
      output.push(value);
    }
  };

  pushCandidate(photo.assetUrl);
  pushCandidate(photo.filePath);
  pushCandidate(photo.fallbackAssetUrl);

  return output;
};

const decodeDataUrlToFile = (dataUrl: string, fileName: string, fallbackMimeType: string): File => {
  const match = dataUrl.match(/^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,(.+)$/i);
  if (!match) {
    throw new Error('Unsupported sampled photo payload');
  }
  const [, mimeTypeGroup, base64] = match;
  const mimeType =
    typeof mimeTypeGroup === 'string' && mimeTypeGroup.trim().length > 0
      ? mimeTypeGroup.trim()
      : fallbackMimeType;
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new File([bytes], fileName, { type: mimeType });
};

const mergeSampledPhotoLists = (
  ...lists: Array<readonly SampledLibraryPhoto[] | null | undefined>
): SampledLibraryPhoto[] => {
  const merged: SampledLibraryPhoto[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    for (const photo of list ?? []) {
      const key = `${photo.filePath}::${photo.assetUrl}`.trim().toLowerCase();
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      merged.push(photo);
    }
  }
  return merged.slice(0, 40);
};

const MAX_WORKSPACE_TASK_RAIL_ITEMS = 12;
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
  const onSelectRemoteHeaderWorkspace = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderWorkspace
  );
  const onSelectRemoteHeaderDeviceWorkspace = useRemoteBootstrapStore(
    state => state.onSelectRemoteHeaderDeviceWorkspace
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
      hostname !== 'aglit.dev' &&
      !hostname.endsWith('.aglit.dev')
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

  const appendConversationMessage = useSessionConversationStore(state => state.appendMessage);
  const queuePendingRemoteNewChatLaunch = React.useCallback(
    async (input: {
      sessionId: string;
      agentId: string;
      workspaceId: string | null;
      message: string;
      attachments?: SendMessageAttachmentInput[] | null;
    }) => {
      const trimmedMessage = input.message.trim();
      const attachments = input.attachments?.length ? input.attachments : undefined;
      if (!trimmedMessage && !attachments) {
        return;
      }

      const clientMessageId = `remote-new-chat-${input.sessionId}`;

      if (trimmedMessage && clientMessageId) {
        appendConversationMessage(
          input.sessionId,
          {
            clientMessageId,
            role: 'user',
            content: trimmedMessage,
            timestamp: new Date(),
            status: 'queued',
            ...(attachments
              ? {
                  attachments: attachments as any,
                }
              : {}),
            metadata: {
              source: 'remote_new_chat_handoff',
            },
          },
          { agentId: input.agentId }
        );
      }

      markOptimisticRemoteSessionActive(input.sessionId, input.agentId);

      useRemoteNewChatLaunchStore.getState().setPendingLaunch({
        sessionId: input.sessionId,
        agentId: input.agentId,
        workspaceId: input.workspaceId,
        message: trimmedMessage,
        attachments: attachments ?? null,
        clientMessageId,
        dispatchState: 'dispatching',
        createdAt: Date.now(),
      });
      try {
        const sendResult = await runtimeAPI.sendMessage(
          trimmedMessage,
          input.agentId,
          input.sessionId,
          {
            attachments: attachments ?? null,
            workspaceId: input.workspaceId,
            clientMessageId,
          }
        );
        if (!sendResult?.success) {
          throw new Error('Failed to persist the new chat message');
        }
        useSessionConversationStore.getState().markMessageAsSent(input.sessionId, clientMessageId);
        useRemoteNewChatLaunchStore.getState().clearLaunch(input.sessionId);
      } catch (error) {
        useRemoteNewChatLaunchStore.getState().setPendingLaunch({
          sessionId: input.sessionId,
          agentId: input.agentId,
          workspaceId: input.workspaceId,
          message: trimmedMessage,
          attachments: attachments ?? null,
          clientMessageId,
          dispatchState: 'retryable',
          createdAt: Date.now(),
        });
        console.warn('[NewChatPage] New chat dispatch is awaiting retry', {
          sessionId: input.sessionId,
          clientMessageId,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
    [appendConversationMessage]
  );
  const agents = useAgentStore(state => state.agents);
  const refreshAgents = useAgentStore(state => state.refreshAgents);
  const setCurrentView = usePageStore(state => state.setCurrentView);
  const isDemoComputer = useProviderSettingsStore(state => state.isDemoComputer);
  const requestSessionNavigation = useSessionNavigationStore(state => state.requestNavigation);
  const remoteResolvedContext = useRemoteResolvedContextStore(state => state.activeContext);
  const remoteScopeWorkspaceId = useRemoteScopeStore(state => state.workspaceId);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const routeWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
  const routeDeviceId = useRemoteRouteStore(state => state.deviceId);
  const routeView = useRemoteRouteStore(state => state.view);
  const routeSessionId = useRemoteRouteStore(state => state.sessionId);
  const routeAgentId = useRemoteRouteStore(state => state.agentId);
  const routeSessionInitAgentId = useRemoteRouteStore(state => state.sessionInitAgentId);
  const replaceRemoteRoute = useRemoteRouteStore(state => state.replaceRoute);
  const pushRemoteRoute = useRemoteRouteStore(state => state.pushRoute);
  const {
    references,
    refreshing: refreshingWorkspaces,
    refreshWorkspaces,
    selectedWorkspace,
    isResolvingRoutedWorkspace,
    setSelectedWorkspaceId,
    forcedReferenceId,
    headerWorkspaces: remoteHeaderWorkspaces,
    selectedHeaderWorkspaceId: selectedRemoteHeaderWorkspaceId,
    isRemoteScopedPage,
  } = useRemoteWorkspaceSelection();
  const {
    workspaces: allHeaderWorkspaces,
    refreshWorkspaces: refreshAllHeaderWorkspaces,
    refreshing: refreshingAllHeaderWorkspaces,
  } = useWorkspace({ includeAllRemoteReferences: true });
  const hasRoutedWorkspaceScope = Boolean(
    (routeWorkspaceId && routeWorkspaceId.trim().length > 0) ||
    (remoteScopeWorkspaceId && remoteScopeWorkspaceId.trim().length > 0) ||
    (forcedReferenceId && forcedReferenceId.trim().length > 0)
  );
  const resolvedRemoteWorkspaceId = resolveRemoteWorkspaceScopeId({
    routeWorkspaceId,
    remoteScopeWorkspaceId,
    forcedReferenceId,
  });
  const isDefaultSelectedWorkspace = isDefaultWorkspace(selectedWorkspace);
  const canonicalSelectedWorkspaceId = isDefaultSelectedWorkspace
    ? null
    : resolveWorkspaceCanonicalId(selectedWorkspace);
  const selectedWorkspaceTaskScopeId =
    resolvedRemoteWorkspaceId || canonicalSelectedWorkspaceId || null;
  const effectiveRemoteWorkspaceTaskScopeId = React.useMemo(() => {
    if (selectedWorkspaceTaskScopeId) {
      return selectedWorkspaceTaskScopeId;
    }
    if (!isRemoteScopedPage) {
      return null;
    }
    return (
      remoteHeaderWorkspaces.find(workspace => !isDefaultWorkspace(workspace))?.id ??
      (!isDefaultWorkspace(selectedWorkspace) ? selectedWorkspace.id : null)
    );
  }, [isRemoteScopedPage, remoteHeaderWorkspaces, selectedWorkspace, selectedWorkspaceTaskScopeId]);
  const effectiveRemoteDeviceId = resolveSelectedRemoteDesktopDeviceId({
    headerDeviceId: remoteHeaderSelectedDeviceId,
    routeDeviceId,
    scopeDeviceId: remoteScopeDeviceId,
  });
  const referencesBySlug = React.useMemo(() => createReferencesBySlug(references), [references]);
  const workspaceReferenceResourceScopeId =
    isRemoteScopedPage && effectiveRemoteWorkspaceTaskScopeId
      ? effectiveRemoteWorkspaceTaskScopeId
      : isDefaultSelectedWorkspace
        ? null
        : canonicalSelectedWorkspaceId;
  const workspaceReferenceResources = useWorkspaceReferenceResources(
    workspaceReferenceResourceScopeId
  );
  const primaryAssistantId = React.useMemo(() => {
    const normalizedPrimaryAssistantId = normalizePrimaryAssistantAgentId(
      selectedWorkspace.primaryAssistantAgentId
    );
    const resolvedRemotePrimaryAssistantId = normalizePrimaryAssistantAgentId(
      remoteResolvedContext?.resolvedAgentId
    );
    const resourcePrimaryAssistantId =
      isRemoteScopedPage && workspaceReferenceResources.agents.length > 0
        ? normalizePrimaryAssistantAgentId(workspaceReferenceResources.agents[0]?.id)
        : null;
    if (!isDefaultSelectedWorkspace) {
      // The authenticated runtime resolves the assistant for the selected device.
      // A workspace's first agent is its default, not the owner of every device.
      // Code resources still take precedence over stale stored workspace defaults.
      return (
        resolvedRemotePrimaryAssistantId ||
        resourcePrimaryAssistantId ||
        normalizedPrimaryAssistantId ||
        ROOT_AGENT_ID
      );
    }
    if (isRemoteScopedLocation()) {
      return (
        resolvedRemotePrimaryAssistantId ||
        normalizedPrimaryAssistantId ||
        resourcePrimaryAssistantId ||
        ROOT_AGENT_ID
      );
    }
    return normalizedPrimaryAssistantId || ROOT_AGENT_ID;
  }, [
    isDefaultSelectedWorkspace,
    isRemoteScopedPage,
    remoteResolvedContext?.resolvedAgentId,
    selectedWorkspace,
    workspaceReferenceResources.agents,
  ]);
  const [remotePrimaryAssistant, setRemotePrimaryAssistant] = React.useState<ApiAgent | null>(null);
  React.useEffect(() => {
    if (!isRemoteScopedLocation() || isDefaultSelectedWorkspace) {
      setRemotePrimaryAssistant(null);
      return;
    }
    let cancelled = false;
    setRemotePrimaryAssistant(null);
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
  }, [isDefaultSelectedWorkspace, primaryAssistantId, selectedWorkspace.id]);
  const workspaceAgents = React.useMemo<WorkspaceAssistantOption[]>(() => {
    const shouldUseWorkspaceResourceAgents =
      !isDefaultSelectedWorkspace ||
      (isRemoteScopedPage &&
        workspaceReferenceResourceScopeId &&
        workspaceReferenceResources.agents.length > 0);
    if (shouldUseWorkspaceResourceAgents) {
      const resourceAgents = workspaceReferenceResources.agents.map(resource => {
        const isPrimaryAssistant = matchesPrimaryAssistantAgentId(primaryAssistantId, {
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
          ? remoteResolvedContext?.resolvedAgentExamplePhrases?.length
            ? remoteResolvedContext.resolvedAgentExamplePhrases
            : selectedWorkspace.primaryAssistantExamplePhrases?.length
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
            selectedWorkspace.primaryAssistantExamplePhrases?.length
              ? selectedWorkspace.primaryAssistantExamplePhrases
              : remotePrimaryAssistant.examplePhrases
          )
            ? {
                examplePhrases: toWorkspaceAssistantExamplePhrases(
                  selectedWorkspace.primaryAssistantExamplePhrases?.length
                    ? selectedWorkspace.primaryAssistantExamplePhrases
                    : remotePrimaryAssistant.examplePhrases
                ),
              }
            : {}),
        });
      }
      const hasPrimaryResourceAgent = resourceAgents.some(agent =>
        matchesPrimaryAssistantAgentId(primaryAssistantId, agent)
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
        const examplePhrases = remoteResolvedContext?.resolvedAgentExamplePhrases?.length
          ? remoteResolvedContext.resolvedAgentExamplePhrases
          : selectedWorkspace.primaryAssistantExamplePhrases?.length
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
        resourceAgents.find(agent => matchesPrimaryAssistantAgentId(primaryAssistantId, agent)) ||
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
        matchesPrimaryAssistantAgentId(primaryAssistantId, {
          id: agent.id,
        })
      ) ||
      agents.find(agent =>
        matchesPrimaryAssistantAgentId(primaryAssistantId, {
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
            ...(remoteResolvedContext?.resolvedAgentExamplePhrases?.length ||
            selectedWorkspace.primaryAssistantExamplePhrases?.length
              ? {
                  examplePhrases: toWorkspaceAssistantExamplePhrases(
                    remoteResolvedContext?.resolvedAgentExamplePhrases?.length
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
    workspaceReferenceResourceScopeId,
    workspaceReferenceResources.agents,
  ]);
  const routeRequestedChatAgentId = React.useMemo(
    () => normalizeSessionAgentId(routeAgentId) ?? normalizeSessionAgentId(routeSessionInitAgentId),
    [routeAgentId, routeSessionInitAgentId]
  );
  const selectedEmployeeScopeKey = React.useMemo(
    () =>
      buildRemoteEmployeeSelectionScopeKey({
        deviceId: effectiveRemoteDeviceId,
        workspaceId: effectiveRemoteWorkspaceTaskScopeId ?? selectedWorkspaceTaskScopeId,
      }),
    [effectiveRemoteDeviceId, effectiveRemoteWorkspaceTaskScopeId, selectedWorkspaceTaskScopeId]
  );
  const resolveSelectedEmployeeId = React.useCallback(
    () =>
      resolveRemoteEmployeeSelection({
        explicitAgentId: routeRequestedChatAgentId,
        persistedAgentId: readRemoteEmployeeSelection(selectedEmployeeScopeKey),
        primaryAssistantId,
        rootAgentId: ROOT_AGENT_ID,
      }),
    [primaryAssistantId, routeRequestedChatAgentId, selectedEmployeeScopeKey]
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
    if (!scopeChanged && !routeRequestedChatAgentId && !resolvedPrimaryChanged) {
      return;
    }
    const nextSelectedEmployeeId = resolveSelectedEmployeeId();
    setSelectedAssistantId(current => {
      // Follow late authenticated identity when the current selection was the
      // default. Preserve explicit or independently selected employees.
      if (!scopeChanged && !routeRequestedChatAgentId && resolvedPrimaryChanged) {
        return current === previousPrimary ? primaryAssistantId : current;
      }
      return current === nextSelectedEmployeeId ? current : nextSelectedEmployeeId;
    });
  }, [
    primaryAssistantId,
    resolveSelectedEmployeeId,
    routeRequestedChatAgentId,
    selectedEmployeeScopeKey,
  ]);
  React.useEffect(() => {
    if (isRemoteScopedPage && !remoteResolvedContext?.resolvedAgentId) {
      return;
    }
    persistRemoteEmployeeSelection(selectedEmployeeScopeKey, selectedAssistantId);
  }, [
    isRemoteScopedPage,
    remoteResolvedContext?.resolvedAgentId,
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
        workspaceReferenceResources.agents.some(resource => resource.id === agent.id)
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
    workspaceReferenceResources.agents,
  ]);
  const selectedEmployeeRepairNeeded = Boolean(
    isRemoteScopedPage &&
    selectedAssistantId &&
    workspaceAgents.length > 0 &&
    !selectedAssistant &&
    !isResolvingRoutedWorkspace
  );
  const themedAgentId =
    selectedAssistant?.id || selectedAssistantId || primaryAssistantId || ROOT_AGENT_ID;
  const agentId = themedAgentId;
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
  const routeChatAgentId = routeRequestedChatAgentId ?? agentId;
  const isRemoteScopedRoute = isRemoteScopedLocation();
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
  const sessionLaunchAgentId = routeChatAgentId;
  const workspaceLaunchAgentId = React.useMemo(() => {
    const candidates = [sessionLaunchAgentId, primaryAssistantId];
    for (const candidate of candidates) {
      const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
      if (!trimmed) {
        continue;
      }
      if (!isDefaultSelectedWorkspace && trimmed === ROOT_AGENT_ID) {
        continue;
      }
      return trimmed;
    }
    return null;
  }, [isDefaultSelectedWorkspace, primaryAssistantId, sessionLaunchAgentId]);
  const remoteScopedAgentReady =
    !isRemoteScopedRoute || Boolean(effectiveRemoteWorkspaceTaskScopeId);
  const stableSessionLaunchAgentId = remoteScopedChatAgentReady ? sessionLaunchAgentId : null;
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
  const mobileRemoteMaterialRequestKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (
      !isDocumentVisible ||
      !isRemoteScopedRoute ||
      !detectMobileEmbed() ||
      remoteScopedDesktopStreamAuthReady ||
      !routeDeviceId
    ) {
      return;
    }
    const requestKey = [routeDeviceId, effectiveRemoteWorkspaceTaskScopeId || 'workspace'].join(
      ':'
    );
    if (mobileRemoteMaterialRequestKeyRef.current === requestKey) {
      return;
    }
    mobileRemoteMaterialRequestKeyRef.current = requestKey;
    void requestMobileRemoteSessionMaterial(routeDeviceId)
      .then(ready => {
        if (ready) {
          setMobileBridgeRuntimeVersion(version => version + 1);
          return;
        }
        if (mobileRemoteMaterialRequestKeyRef.current === requestKey) {
          mobileRemoteMaterialRequestKeyRef.current = null;
        }
      })
      .catch(() => {
        if (mobileRemoteMaterialRequestKeyRef.current === requestKey) {
          mobileRemoteMaterialRequestKeyRef.current = null;
        }
      });
  }, [
    effectiveRemoteWorkspaceTaskScopeId,
    isDocumentVisible,
    isRemoteScopedRoute,
    mobileBridgeRuntimeVersion,
    remoteScopedDesktopStreamAuthReady,
    routeDeviceId,
  ]);
  useActiveSessionsStream(isDocumentVisible && (!isRemoteScopedRoute || remoteScopedAgentReady));
  const shouldLoadTasks = !isRemoteScopedRoute;
  const tasksQuery = useTasks({
    enabled: shouldLoadTasks,
    workspaceId: effectiveRemoteWorkspaceTaskScopeId,
    agentId: sessionLaunchAgentId,
    deviceId: isRemoteScopedRoute
      ? routeDeviceId || remoteScopeDeviceId || remoteHeaderSelectedDeviceId
      : null,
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
  const shouldShowConcreteChatRuntimeLoading = Boolean(
    isConcreteChatRuntimePending &&
    mountedConcreteChatRuntimeSessionRef.current !== concreteRouteSessionId
  );
  const shouldShowWorkspaceLoading =
    isRemoteScopedPage && !hasConcreteChatRoute && !effectiveRemoteWorkspaceTaskScopeId;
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
      sessionLaunchAgentId,
      primaryAssistantId,
      selectedAssistantId,
      workspaceAgentCount: workspaceAgents.length,
      workspaceReferenceAgentCount: workspaceReferenceResources.agents.length,
      isDefaultSelectedWorkspace,
      selectedWorkspaceId: selectedWorkspace.id,
      routeWorkspaceId,
      routeDeviceId,
      remoteScopeWorkspaceId,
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
    agentId,
    isDefaultSelectedWorkspace,
    isRemoteScopedPage,
    isResolvingRoutedWorkspace,
    primaryAssistantId,
    remoteHeaderSelectedDeviceId,
    remoteResolvedContext,
    remoteScopeDeviceId,
    remoteScopeWorkspaceId,
    remoteScopedAgentReady,
    routeDeviceId,
    routeWorkspaceId,
    selectedAssistantId,
    selectedWorkspace.id,
    effectiveRemoteWorkspaceTaskScopeId,
    selectedWorkspaceTaskScopeId,
    shouldShowWorkspaceLoading,
    workspaceAgents.length,
    workspaceReferenceResources.agents.length,
  ]);
  const runTaskMutation = useRunTask();
  const updateTaskMutation = useUpdateTask();
  const selectedAgentRecord = React.useMemo(
    () => agents.find(candidate => candidate.id === agentId) || null,
    [agentId, agents]
  );
  const primaryAssistantAgentRecord = React.useMemo(
    () =>
      agents.find(candidate =>
        matchesPrimaryAssistantAgentId(primaryAssistantId, { id: candidate.id })
      ) || null,
    [agents, primaryAssistantId]
  );
  const referencePrimaryAgent = React.useMemo(
    () =>
      !isDefaultSelectedWorkspace
        ? (workspaceReferenceResources.agents.find(agent =>
            matchesPrimaryAssistantAgentId(primaryAssistantId, { id: agent.id })
          ) ?? null)
        : null,
    [isDefaultSelectedWorkspace, primaryAssistantId, workspaceReferenceResources.agents]
  );
  const referencePrimaryAgentName = referencePrimaryAgent?.name;
  const isRemoteReferenceWorkspace = isRemoteScopedLocation() && !isDefaultSelectedWorkspace;
  const selectedAgentRecordName = selectedAgentRecord?.name?.trim();
  const selectedAgentRecordDescription =
    selectedAgentRecord?.shortDescription?.trim() || selectedAgentRecord?.description?.trim();
  const agentDisplayName =
    (agentId === primaryAssistantId
      ? stripTrailingWorkspaceSuffix(selectedWorkspace.primaryAssistantName) ||
        stripTrailingWorkspaceSuffix(remotePrimaryAssistant?.name?.trim()) ||
        stripTrailingWorkspaceSuffix(referencePrimaryAgentName) ||
        'Assistant'
      : selectedAssistant?.name?.trim() || selectedAgentRecordName) ||
    stripTrailingWorkspaceSuffix(referencePrimaryAgentName) ||
    stripTrailingWorkspaceSuffix(selectedWorkspace.primaryAssistantName) ||
    'Assistant';
  const openAgentConfigForTarget = useAgentConfigStore(state => state.openForTarget);
  const agentDescription = React.useMemo(() => {
    const workspaceDescription =
      agentId === primaryAssistantId
        ? selectedWorkspace.primaryAssistantShortDescription?.trim()
        : undefined;
    const referencePrimaryAgentDescription = referencePrimaryAgent?.description?.trim();
    const selectedAssistantDescription =
      selectedAssistant?.shortDescription?.trim() ||
      selectedAssistant?.description?.trim() ||
      selectedAgentRecordDescription;
    const remoteAssistantDescription =
      agentId === primaryAssistantId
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
    agentId,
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
    remoteResolvedContext?.resolvedAgentId &&
    matchesPrimaryAssistantAgentId(primaryAssistantId, {
      id: remoteResolvedContext.resolvedAgentId,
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
    matchesPrimaryAssistantAgentId(primaryAssistantId, { id: agentId }) ||
    isResolvedPrimaryAssistant ||
    isNamedPrimaryAssistant
      ? selectedWorkspace.primaryAssistantExamplePhrases
      : undefined;
  const fallbackPrimaryAssistantAgentExamplePhrases =
    fallbackWorkspaceExamplePhrases !== undefined
      ? primaryAssistantAgentRecord?.examplePhrases
      : undefined;
  const fallbackSessionProvider = React.useMemo<Provider>(
    () => normalizeSessionProvider(selectedAgentRecord?.providerSettings?.chatProvider),
    [selectedAgentRecord?.providerSettings?.chatProvider]
  );
  const [detectedCliExamplePhrases, setDetectedCliExamplePhrases] = React.useState<string[]>([]);
  const agentExamplePhrases = React.useMemo(
    () =>
      collectExamplePhraseStrings(
        undefined,
        selectedAssistant?.examplePhrases,
        selectedAgentRecord?.examplePhrases,
        remoteResolvedContext?.resolvedAgentExamplePhrases,
        remotePrimaryAssistant?.examplePhrases,
        referencePrimaryAgent?.examplePhrases,
        fallbackWorkspaceExamplePhrases,
        fallbackPrimaryAssistantAgentExamplePhrases,
        detectedCliExamplePhrases
      ),
    [
      fallbackWorkspaceExamplePhrases,
      fallbackPrimaryAssistantAgentExamplePhrases,
      detectedCliExamplePhrases,
      referencePrimaryAgent?.examplePhrases,
      remoteResolvedContext?.resolvedAgentExamplePhrases,
      remotePrimaryAssistant?.examplePhrases,
      selectedAgentRecord?.examplePhrases,
      selectedAssistant?.examplePhrases,
    ]
  );
  const rotatingComposerExamplePhrases = React.useMemo(() => {
    if (agentId !== ROOT_AGENT_ID) {
      return agentExamplePhrases;
    }
    const heroPhrases = collectExamplePhraseStrings(
      { tagFilter: 'hero' },
      selectedAssistant?.examplePhrases,
      selectedAgentRecord?.examplePhrases,
      remoteResolvedContext?.resolvedAgentExamplePhrases,
      remotePrimaryAssistant?.examplePhrases,
      referencePrimaryAgent?.examplePhrases,
      fallbackWorkspaceExamplePhrases,
      fallbackPrimaryAssistantAgentExamplePhrases
    );
    return heroPhrases.length > 0 ? heroPhrases : agentExamplePhrases;
  }, [
    agentExamplePhrases,
    agentId,
    fallbackWorkspaceExamplePhrases,
    fallbackPrimaryAssistantAgentExamplePhrases,
    referencePrimaryAgent?.examplePhrases,
    remoteResolvedContext?.resolvedAgentExamplePhrases,
    remotePrimaryAssistant?.examplePhrases,
    selectedAgentRecord?.examplePhrases,
    selectedAssistant?.examplePhrases,
  ]);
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
        if (!isDefaultSelectedWorkspace) {
          return true;
        }
        return matchesWorkspace(resolveManagedTaskSource(task), selectedWorkspace);
      }),
    [isDefaultSelectedWorkspace, selectedWorkspace, tasks]
  );
  const homeTasks = React.useMemo(() => {
    const statusRank: Record<string, number> = { active: 0, draft: 1, paused: 2 };
    const taskTimestamp = (task: UITask): number => {
      const updatedAt = (task as { updatedAt?: unknown }).updatedAt;
      const createdAt = (task as { createdAt?: unknown }).createdAt;
      const parsedUpdatedAt = typeof updatedAt === 'string' ? Date.parse(updatedAt) : Number.NaN;
      if (Number.isFinite(parsedUpdatedAt)) {
        return parsedUpdatedAt;
      }
      const parsedCreatedAt = typeof createdAt === 'string' ? Date.parse(createdAt) : Number.NaN;
      return Number.isFinite(parsedCreatedAt) ? parsedCreatedAt : 0;
    };
    return [...scopedTasks].sort((a, b) => {
      if (!isDefaultSelectedWorkspace) {
        const aManaged = Boolean(resolveManagedTaskSource(a));
        const bManaged = Boolean(resolveManagedTaskSource(b));
        if (aManaged !== bManaged) {
          return aManaged ? 1 : -1;
        }
        if (!aManaged && !bManaged) {
          const timestampDiff = taskTimestamp(b) - taskTimestamp(a);
          if (timestampDiff !== 0) {
            return timestampDiff;
          }
        }
      }
      const rankDiff = (statusRank[a.status] ?? 99) - (statusRank[b.status] ?? 99);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return (a.name || '').localeCompare(b.name || '');
    });
  }, [isDefaultSelectedWorkspace, scopedTasks]);
  const emailTriggerMailboxes = React.useMemo(
    () =>
      Array.from(
        new Set(
          scopedTasks
            .flatMap(task => collectEmailTriggerMailboxes(task, agentId, agentDisplayName))
            .map(value => value.trim())
        )
      ),
    [agentDisplayName, agentId, scopedTasks]
  );
  const emailTriggerHint = emailTriggerMailboxes.length > 0;
  const demoDeviceHint = isDemoComputer === true;
  const useWorkspaceTaskRailOnly = false;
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
        routeDeviceId ?? remoteScopeDeviceId,
        resolvedRemoteWorkspaceId ?? canonicalSelectedWorkspaceId
      ),
    [
      canonicalSelectedWorkspaceId,
      mobileEmbedRevision,
      remoteScopeDeviceId,
      resolvedRemoteWorkspaceId,
      routeDeviceId,
    ]
  );
  const [draft, setDraft] = React.useState(() =>
    readMobileComposerDraft(mobileComposerDraftStorageKey)
  );
  const mobileComposerDraftStorageKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (mobileComposerDraftStorageKeyRef.current !== mobileComposerDraftStorageKey) {
      mobileComposerDraftStorageKeyRef.current = mobileComposerDraftStorageKey;
      const storedDraft = readMobileComposerDraft(mobileComposerDraftStorageKey);
      if (storedDraft || !mobileComposerDraftStorageKey) {
        setDraft(storedDraft);
        return;
      }
      void requestMobileComposerDraftFromNative(mobileComposerDraftStorageKey).then(
        restoredDraft => {
          if (
            mobileComposerDraftStorageKeyRef.current === mobileComposerDraftStorageKey &&
            restoredDraft !== null
          ) {
            setDraft(restoredDraft);
          }
        }
      );
      return;
    }
    persistMobileComposerDraft(mobileComposerDraftStorageKey, draft);
    if (mobileComposerDraftStorageKey) {
      persistMobileComposerDraftToNative(mobileComposerDraftStorageKey, draft);
    }
  }, [draft, mobileComposerDraftStorageKey]);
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
  const [launchingVoice, setLaunchingVoice] = React.useState(false);
  const [inlineVoiceSession, setInlineVoiceSession] = React.useState<{
    sessionId: string;
    agentId: string;
  } | null>(null);
  const [todoDialogOpen, setTodoDialogOpen] = React.useState(false);
  const [queuedMessages, setQueuedMessages] = React.useState<SessionTodoItem[]>([]);
  const queuedPendingCount = React.useMemo(
    () => deriveQueuedTodoPendingCount({ items: queuedMessages }) ?? 0,
    [queuedMessages]
  );
  const [sampledLibraryPhotos, setSampledLibraryPhotos] = React.useState<
    Awaited<ReturnType<typeof sampleLibraryPhotos>>
  >([]);
  const [, setSuggestionRailItems] = React.useState<AglitCardRailItem[]>([]);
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
  const [chatPanelWidth, setChatPanelWidth] = React.useState(NEW_CHAT_PANEL_DEFAULT_WIDTH_PX);
  const lastStreamWorkspaceKeyRef = React.useRef<string | null>(null);
  const [chatsDrawerOpen, setChatsDrawerOpen] = React.useState(false);
  const openMiniChat = useWebChatDockStore(state => state.openChat);
  const personalizationReferenceId = isDefaultSelectedWorkspace ? null : selectedWorkspace.id;
  const personalizationEnabled = !isRemoteScopedLocation() && isDefaultSelectedWorkspace;
  const { personalization: homePersonalization, setPersonalization: setHomePersonalization } =
    useHomePersonalization(personalizationReferenceId, {
      enabled: personalizationEnabled,
    });
  const { personalization: myraPersonalization } = useHomePersonalization(undefined, {
    enabled: personalizationEnabled,
    scopeId:
      isDefaultSelectedWorkspace && agentId !== MYRA_PERSONALIZATION_AGENT_ID
        ? MYRA_PERSONALIZATION_AGENT_ID
        : undefined,
  });
  const combinedPersonalization = React.useMemo<HomePersonalization | null>(() => {
    const primary = homePersonalization;
    const fallback =
      isDefaultSelectedWorkspace && agentId !== MYRA_PERSONALIZATION_AGENT_ID
        ? myraPersonalization
        : null;

    if (!primary && !fallback) {
      return null;
    }

    const pickRicherList = <T,>(
      first: readonly T[] | undefined,
      second: readonly T[] | undefined,
      score: (item: T) => number
    ): T[] | undefined => {
      if (!first?.length) {
        return second ? [...second] : undefined;
      }
      if (!second?.length) {
        return [...first];
      }
      const firstScore = first.reduce((total, item) => total + score(item), 0);
      const secondScore = second.reduce((total, item) => total + score(item), 0);
      return firstScore >= secondScore ? [...first] : [...second];
    };

    const backgroundScore = (item: HomeBackgroundPersonalization): number =>
      ((typeof item.originalPhotoAssetUrl === 'string' &&
        item.originalPhotoAssetUrl.trim().length > 0) ||
      (typeof item.originalPhotoFilePath === 'string' &&
        item.originalPhotoFilePath.trim().length > 0)
        ? 3
        : 0) +
      (typeof item.prompt === 'string' && item.prompt.trim().length > 0 ? 2 : 0) +
      (typeof item.locationLabel === 'string' && item.locationLabel.trim().length > 0 ? 1 : 0);
    const musicScore = (item: HomeMusicPersonalization): number =>
      (typeof item.title === 'string' && item.title.trim().length > 0 ? 3 : 0) +
      (typeof item.prompt === 'string' && item.prompt.trim().length > 0 ? 2 : 0) +
      ((typeof item.albumArtAssetUrl === 'string' && item.albumArtAssetUrl.trim().length > 0) ||
      (typeof item.albumArtUrl === 'string' && item.albumArtUrl.trim().length > 0)
        ? 1
        : 0);

    const resolvedBackgrounds = pickRicherList(
      primary?.backgrounds,
      fallback?.backgrounds,
      backgroundScore
    );
    const resolvedMusic = pickRicherList(primary?.music, fallback?.music, musicScore);
    const primaryTheme =
      primary?.theme && Object.keys(primary.theme).length > 0 ? primary.theme : undefined;
    const fallbackTheme =
      fallback?.theme && Object.keys(fallback.theme).length > 0 ? fallback.theme : undefined;

    return {
      version: primary?.version ?? fallback?.version ?? 1,
      updatedAt:
        [primary?.updatedAt, fallback?.updatedAt]
          .filter((value): value is string => Boolean(value))
          .sort()
          .at(-1) ?? new Date().toISOString(),
      ...(resolvedBackgrounds ? { backgrounds: resolvedBackgrounds } : {}),
      ...(resolvedMusic ? { music: resolvedMusic } : {}),
      ...(primaryTheme || fallbackTheme ? { theme: primaryTheme ?? fallbackTheme } : {}),
    };
  }, [agentId, homePersonalization, isDefaultSelectedWorkspace, myraPersonalization]);
  const draftSessionPromiseRef = React.useRef<Promise<string | null> | null>(null);
  const newMiniChatPromiseRef = React.useRef<Promise<void> | null>(null);
  const createdSessionAgentIdsRef = React.useRef<Record<string, string>>({});
  const suggestionBatchCounterRef = React.useRef(0);
  const suggestionRefreshRequestIdRef = React.useRef(0);
  const appendingSuggestionBatchRef = React.useRef(false);
  const autoRefreshedWorkspaceIdRef = React.useRef<string | null>(null);
  const sampledLibraryPhotosRef = React.useRef<Awaited<ReturnType<typeof sampleLibraryPhotos>>>([]);
  const lastPersonalizationUpdateRef = React.useRef<string | null>(null);
  const handleExamplePhraseClickRef = React.useRef<
    | ((selection: {
        message: string;
        photo?: SampledLibraryPhoto;
        enableAutopilot?: boolean;
        targetAgentId?: string;
        provider?: 'codex' | 'claude' | 'gemini';
      }) => void)
    | null
  >(null);
  const refreshRandomSuggestionsRef = React.useRef<
    ((options?: { prioritizeLibraryPhotos?: boolean }) => Promise<void>) | null
  >(null);
  const getCreatedSessionAgentId = React.useCallback(
    (sessionId: string, fallbackAgentId: string | null | undefined): string | null => {
      return (
        normalizeSessionAgentId(createdSessionAgentIdsRef.current[sessionId]) ??
        normalizeSessionAgentId(fallbackAgentId)
      );
    },
    []
  );

  React.useEffect(() => {
    sampledLibraryPhotosRef.current = sampledLibraryPhotos;
  }, [sampledLibraryPhotos]);

  const theme = React.useMemo<HomePersonalizationTheme | undefined>(
    () => (isDefaultSelectedWorkspace ? homePersonalization?.theme : undefined),
    [homePersonalization?.theme, isDefaultSelectedWorkspace]
  );
  const workspaceBranding = useWorkspaceBranding(selectedWorkspace);
  const workspaceThemeStyle = useWorkspaceThemeStyle(selectedWorkspace);
  const themeSurfaceClassName = React.useMemo(() => {
    switch (theme?.accentPreset) {
      case 'ocean-mint':
        return "before:absolute before:inset-0 before:bg-[radial-gradient(circle_at_top_right,rgba(23,23,23,0.05),transparent_34%),radial-gradient(circle_at_bottom_left,rgba(115,115,115,0.08),transparent_28%)] before:content-['']";
      case 'sunrise':
        return "before:absolute before:inset-0 before:bg-[radial-gradient(circle_at_top_right,rgba(23,23,23,0.05),transparent_34%),radial-gradient(circle_at_bottom_left,rgba(115,115,115,0.08),transparent_28%)] before:content-['']";
      case 'blue-sky':
      default:
        return "before:absolute before:inset-0 before:bg-[radial-gradient(circle_at_top_right,rgba(23,23,23,0.05),transparent_34%),radial-gradient(circle_at_bottom_left,rgba(115,115,115,0.08),transparent_28%)] before:content-['']";
    }
  }, [theme?.accentPreset]);
  const bodyFontStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (theme?.bodyFontFamily) {
      return { fontFamily: theme.bodyFontFamily };
    }
    if (theme?.bodyFont === 'sans') {
      return { fontFamily: '"Sora", "Segoe UI", sans-serif' };
    }
    if (theme?.bodyFont === 'script') {
      return { fontFamily: '"Parisienne", "Brush Script MT", cursive' };
    }
    return undefined;
  }, [theme?.bodyFont, theme?.bodyFontFamily]);
  const pageSurfaceStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    const baseFontFamily = workspaceBranding.fontFamily;
    const workspaceBackgroundLayer = workspaceBranding.backgroundLayer;
    if (!theme && !bodyFontStyle && !baseFontFamily && !workspaceBackgroundLayer) {
      return undefined;
    }
    const accentGradient =
      Array.isArray(theme?.accentGradient) && theme.accentGradient.length >= 2
        ? `linear-gradient(140deg, ${theme.accentGradient.join(', ')})`
        : undefined;
    const themeLayers = [
      workspaceBackgroundLayer,
      ...(theme
        ? [
            accentGradient,
            'radial-gradient(circle at top right, rgba(255,255,255,0.08), transparent 30%)',
            'radial-gradient(circle at bottom left, rgba(15,23,42,0.16), transparent 36%)',
          ]
        : []),
    ].filter(Boolean);
    return {
      ...bodyFontStyle,
      ...(baseFontFamily ? { fontFamily: baseFontFamily } : {}),
      ...(theme?.surfaceTint ? { backgroundColor: theme.surfaceTint } : {}),
      ...(themeLayers.length > 0 ? { backgroundImage: themeLayers.join(', ') } : {}),
      backgroundAttachment: 'fixed',
    };
  }, [bodyFontStyle, theme, workspaceBranding.backgroundLayer, workspaceBranding.fontFamily]);

  const deviceDesktopAgentId = useDeviceDesktopAgentId({
    deviceId: effectiveRemoteDeviceId,
    workspaceId: effectiveRemoteWorkspaceTaskScopeId || selectedWorkspace.id,
  });
  const streamOnlySessionId = React.useMemo(() => {
    return buildRemoteDesktopStreamSessionId({
      agentId: stableSessionLaunchAgentId,
      deviceId: effectiveRemoteDeviceId,
      remoteScoped: isRemoteScopedRoute,
      workspaceId: effectiveRemoteWorkspaceTaskScopeId || selectedWorkspace.id,
    });
  }, [
    effectiveRemoteDeviceId,
    effectiveRemoteWorkspaceTaskScopeId,
    isRemoteScopedRoute,
    selectedWorkspace.id,
    stableSessionLaunchAgentId,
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
  const selectedLiveStreamDeviceId = effectiveRemoteDeviceId;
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
  const draftSessionRunActive = useSessionStreamingStore(state =>
    draftSessionId ? state.getActivityState(draftSessionId).isRunActive : false
  );
  const pendingAttachments = useAttachmentStore(state =>
    normalizePendingAttachments(state.attachments[attachmentSessionId])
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
    return streams;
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
    agentId: isRemoteScopedRoute ? (deviceDesktopAgentId ?? undefined) : stableSessionLaunchAgentId,
    workspaceId: effectiveRemoteWorkspaceTaskScopeId,
    currentSessionId: streamSessionId,
    currentSessionAgentId: isRemoteScopedRoute
      ? (deviceDesktopAgentId ?? undefined)
      : stableSessionLaunchAgentId,
    resolvedAgentId: isRemoteScopedRoute
      ? (deviceDesktopAgentId ?? undefined)
      : stableSessionLaunchAgentId,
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
    const scopedWorkspaceId = effectiveRemoteWorkspaceTaskScopeId?.trim();
    const scopedDeviceId = effectiveRemoteDeviceId;
    if (isRemoteScopedLocation() && !scopedWorkspaceId) {
      return false;
    }
    if (scopedWorkspaceId) {
      const selectedCanonicalWorkspaceId = isDefaultSelectedWorkspace
        ? ''
        : resolveWorkspaceCanonicalId(selectedWorkspace).trim();
      const selectedWorkspaceMatches =
        selectedWorkspace.id === scopedWorkspaceId ||
        selectedCanonicalWorkspaceId === scopedWorkspaceId;
      if (!selectedWorkspaceMatches) {
        return false;
      }
      if (scopedDeviceId) {
        const selectedDevice = remoteHeaderDevices.find(
          device => device.deviceId.trim() === scopedDeviceId
        );
        if (!selectedDevice) {
          return false;
        }
        const managedWorkspaceIds = getRemoteHeaderDeviceManagedWorkspaceIds(selectedDevice);
        if (managedWorkspaceIds.size === 0) {
          return false;
        }
        return [scopedWorkspaceId, selectedWorkspace.id, selectedCanonicalWorkspaceId].some(
          workspaceId => workspaceId && managedWorkspaceIds.has(workspaceId)
        );
      }
      return true;
    }
    return !isDefaultSelectedWorkspace;
  }, [
    isDefaultSelectedWorkspace,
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
  const isCompactStreamViewport = useCompactStreamViewport(streamStageElementRef);
  const handleFocusLiveStream = React.useCallback(
    (targetSessionId: string | null, streamId: string, options?: { requestRetry?: boolean }) => {
      if (!streamId) {
        return;
      }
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
      forceHydrateLiveStreams(targetSessionId, stableSessionLaunchAgentId);
    },
    [
      forceHydrateLiveStreams,
      isCompactStreamViewport,
      setSelectedLiveStream,
      stableSessionLaunchAgentId,
      streamSessionId,
    ]
  );
  const handleSelectLiveStreamTile = React.useCallback(
    (streamId: string, requestedSessionId?: string | null) => {
      setParticipantDesktopOpenScope(null);
      const selectedStream = liveStreams.find(stream => stream.streamId === streamId) ?? null;
      const targetSessionId =
        requestedSessionId?.trim() || selectedStream?.sessionId?.trim() || streamSessionId;
      if (isAppLikeLiveStream(selectedStream)) {
        const selectedWindowId =
          typeof selectedStream?.windowId === 'string' ||
          typeof selectedStream?.windowId === 'number'
            ? selectedStream.windowId
            : undefined;
        void p1_desktopTools
          .desktop(
            {
              action: 'focus',
              ...(selectedStream?.appId ? { appId: selectedStream.appId } : {}),
              ...(selectedStream?.appName ? { appName: selectedStream.appName } : {}),
              ...(selectedWindowId != null ? { windowId: selectedWindowId } : {}),
              ...(selectedStream?.windowName ? { windowTitle: selectedStream.windowName } : {}),
            } as any,
            'UI: Focus app selected from stream picker',
            {
              agentId: stableSessionLaunchAgentId ?? undefined,
              hiddenFromConversation: true,
              sessionId: targetSessionId ?? undefined,
              source: 'user',
              userHidden: true,
              userInitiated: true,
              workspaceId: effectiveRemoteWorkspaceTaskScopeId ?? undefined,
            }
          )
          .catch(error => {
            console.warn('[NewChatPage] Failed to focus selected app stream target:', error);
          });
        if (desktopLiveStream) {
          handleFocusLiveStream(
            desktopLiveStream.sessionId?.trim() || targetSessionId,
            desktopLiveStream.streamId,
            { requestRetry: false }
          );
        }
        return;
      }
      if (isBrowserLikeLiveStream(selectedStream) && selectedStream?.tabId != null) {
        void p1_browserTools
          .browser(
            {
              action: 'switch_tab',
              tabId: selectedStream.tabId,
              ...(selectedStream.windowId != null ? { windowId: selectedStream.windowId } : {}),
            } as any,
            'UI: Focus browser tab selected from stream picker',
            {
              agentId: stableSessionLaunchAgentId ?? undefined,
              hiddenFromConversation: true,
              sessionId: targetSessionId ?? undefined,
              source: 'user',
              userHidden: true,
              userInitiated: true,
              workspaceId: effectiveRemoteWorkspaceTaskScopeId ?? undefined,
            }
          )
          .catch(error => {
            console.warn('[NewChatPage] Failed to focus selected browser tab:', error);
          });
      }
      handleFocusLiveStream(targetSessionId, streamId, {
        requestRetry:
          isBrowserLikeLiveStream(selectedStream) || isAppLikeLiveStream(selectedStream),
      });
    },
    [
      desktopLiveStream,
      effectiveRemoteWorkspaceTaskScopeId,
      handleFocusLiveStream,
      liveStreams,
      stableSessionLaunchAgentId,
      streamSessionId,
    ]
  );
  const handleOpenStreamFromStage = React.useCallback(
    (targetSessionId: string, streamId: string) => {
      handleSelectLiveStreamTile(streamId, targetSessionId);
    },
    [handleSelectLiveStreamTile]
  );
  const embeddedLiveStreamExpanded = Boolean(expandedLiveStream);
  const initialDesktopPlaceholderStream = React.useMemo<WorkspaceConfiguredStream | null>(
    () =>
      isRemoteScopedRoute || isMobileEmbeddedNewChat
        ? ({
            id: 'initial-desktop',
            displayName: 'Desktop',
            type: 'desktop',
            alias: 'desktop',
            layout: 'focused',
          } as WorkspaceConfiguredStream)
        : null,
    [isMobileEmbeddedNewChat, isRemoteScopedRoute]
  );
  // Match the stacked chat breakpoint as well as a constrained split-panel width.
  // A deliberate thumbnail selection still opens the full stream.
  const shouldUseCompactStreamStage = isCompactStreamViewport && !expandedLiveStream;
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
    if (!hasConfiguredWorkspaceStreams || !attachmentSessionId || !agentId) {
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
        buildConfiguredStreamPlaceholder(configuredStream, attachmentSessionId, agentId, {
          status:
            configuredStreamLaunchState[configuredStream.id] === 'error' ? 'error' : 'running',
        })
      );
    }
    return placeholders;
  }, [
    agentId,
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
    if (!streamSessionId || !hasConfiguredWorkspaceStreams || !stableSessionLaunchAgentId) {
      return;
    }
    const hydrationKey = `${streamSessionId}:${stableSessionLaunchAgentId}`;
    if (automaticLiveStreamHydrationKeyRef.current === hydrationKey) {
      return;
    }
    automaticLiveStreamHydrationKeyRef.current = hydrationKey;
    forceHydrateLiveStreams(streamSessionId, stableSessionLaunchAgentId);
  }, [
    forceHydrateLiveStreams,
    hasConfiguredWorkspaceStreams,
    stableSessionLaunchAgentId,
    streamSessionId,
  ]);
  React.useEffect(() => {
    if (!hasConfiguredWorkspaceStreams || liveStreams.length === 0) {
      return;
    }
    const updates: Array<{
      sessionId: string;
      stream: LiveStream;
      agentId?: string | null;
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
      const targetAgentId =
        match.agentId || routeChatAgentId || sessionLaunchAgentId || agentId || undefined;
      configuredStreamMetadataRepairKeysRef.current.add(repairKey);
      updates.push({
        sessionId: targetSessionId,
        agentId: targetAgentId,
        stream: mergeConfiguredStreamMetadata(
          match,
          configuredStream,
          targetSessionId,
          targetAgentId
        ),
      });
    }
    if (updates.length === 0) {
      return;
    }
    const store = useLiveStreamStore.getState();
    for (const update of updates) {
      store.updateStream(update.sessionId, update.stream, update.agentId ?? undefined);
    }
  }, [
    activeRouteSessionId,
    agentId,
    hasConfiguredWorkspaceStreams,
    liveStreams,
    preservedStreamSessionId,
    routeChatAgentId,
    sessionLaunchAgentId,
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
  const handleToggleLiveStreamFullscreen = React.useCallback((streamId: string) => {
    setFullscreenLiveStreamId(current => (current === streamId ? null : streamId));
  }, []);
  const handleCloseEmbeddedLiveStream = React.useCallback(() => {
    setFocusedLiveStreamId(null);
    setFullscreenLiveStreamId(null);
  }, []);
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
    () => effectiveRemoteDeviceId || `agent:${agentId}`,
    [agentId, remoteHeaderSelectedDeviceId, remoteScopeDeviceId, routeDeviceId]
  );
  const headerSelectorDevices = React.useMemo<RemoteHeaderDeviceOption[]>(() => {
    if (remoteHeaderDevices.length > 0) {
      return [...remoteHeaderDevices];
    }
    return [
      {
        deviceId: fallbackHeaderDeviceId,
        deviceName: agentDisplayName,
        platform: 'mac',
        enabled: true,
        isHealthy: true,
        registrationType: 'managed',
      },
    ];
  }, [agentDisplayName, fallbackHeaderDeviceId, remoteHeaderDevices]);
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
    routeDeviceId?.trim() ||
    remoteHeaderSelectedDeviceId?.trim() ||
    remoteScopeDeviceId?.trim() ||
    headerSelectorDevices[0]?.deviceId ||
    fallbackHeaderDeviceId;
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
  const headerSelectorSelectedWorkspaceId =
    (resolvedRemoteWorkspaceId &&
    headerSelectorWorkspaces.some(workspace => workspace.id === resolvedRemoteWorkspaceId)
      ? resolvedRemoteWorkspaceId
      : null) ??
    headerSelectorWorkspaces.find(workspace => workspace.id === selectedRemoteHeaderWorkspaceId)
      ?.id ??
    headerSelectorWorkspaces.find(workspace => workspace.id === selectedWorkspace.id)?.id ??
    headerSelectorWorkspaces[0]?.id ??
    selectedWorkspace.id;
  const getHeaderWorkspacePrimaryAssistantId = React.useCallback(
    (workspaceId: string | null): string | null => {
      if (!workspaceId) {
        return null;
      }
      const workspace = headerSelectorWorkspaces.find(candidate => candidate.id === workspaceId);
      if (!workspace || isDefaultWorkspace(workspace)) {
        return null;
      }
      return normalizePrimaryAssistantAgentId(workspace.primaryAssistantAgentId) ?? null;
    },
    [headerSelectorWorkspaces]
  );
  const navigateHeaderSelectorDevice = React.useCallback(
    (
      deviceId: string,
      workspaceId?: string | null,
      options?: { routeManagedByBootstrap?: boolean }
    ) => {
      const normalizedDeviceId = deviceId.trim();
      if (!normalizedDeviceId) {
        return;
      }
      const normalizedWorkspaceId =
        typeof workspaceId === 'string' && workspaceId.trim().length > 0
          ? workspaceId.trim()
          : headerSelectorSelectedWorkspaceId &&
              headerSelectorSelectedWorkspaceId.trim().toLowerCase() !== 'default'
            ? headerSelectorSelectedWorkspaceId
            : null;
      const currentDeviceId = effectiveRemoteDeviceId?.trim() || null;
      const currentWorkspaceId = effectiveRemoteWorkspaceTaskScopeId?.trim() || null;
      const isEmployeeSwap =
        (currentDeviceId && currentDeviceId !== normalizedDeviceId) ||
        (normalizedWorkspaceId &&
          currentWorkspaceId &&
          currentWorkspaceId !== normalizedWorkspaceId);
      const openSessionId = concreteRouteSessionId?.trim() || null;
      if (isEmployeeSwap && openSessionId) {
        const conversationRecord =
          useSessionConversationStore.getState().conversations[openSessionId];
        const stashAgentId = normalizeSessionAgentId(conversationRecord?.agentId);
        const taskId = resolveSessionTaskId(conversationRecord) || null;
        const title = resolveMiniChatTitle(
          conversationRecord?.title,
          conversationRecord?.sessionContext,
          { taskId }
        );
        if (stashAgentId)
          openMiniChat({
            sessionId: openSessionId,
            agentId: stashAgentId,
            title: title.title,
            hasExplicitTitle: title.hasExplicitTitle,
            participants: [
              {
                id: stashAgentId,
                name: conversationRecord?.agentName?.trim() || 'Assistant',
              },
            ],
            taskId,
            workspaceId: currentWorkspaceId,
            deviceId: currentDeviceId,
            returnView: 'new-chat',
          });
      }
      if (options?.routeManagedByBootstrap) {
        return;
      }
      const nextPrimaryAssistantId = getHeaderWorkspacePrimaryAssistantId(normalizedWorkspaceId);
      pushRemoteRoute({
        deviceId: normalizedDeviceId,
        workspaceId: normalizedWorkspaceId,
        view: 'new-chat',
        sessionId: null,
        mode: 'text',
        agentId: nextPrimaryAssistantId,
        sessionInitAgentId: nextPrimaryAssistantId,
      });
      setCurrentView('new-chat');
    },
    [
      agentId,
      concreteRouteSessionId,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      getHeaderWorkspacePrimaryAssistantId,
      headerSelectorSelectedWorkspaceId,
      openMiniChat,
      pushRemoteRoute,
      routeChatAgentId,
      selectedAssistant?.name,
      sessionLaunchAgentId,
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
    const deviceId = effectiveRemoteDeviceId || '';
    if (deviceId && embeddedStreamWorkspaceId) {
      url.pathname = buildRemoteAccessViewPath(deviceId, embeddedStreamWorkspaceId, {
        page: 'new-chat',
        sessionId: null,
      });
    } else if (deviceId) {
      url.pathname = buildRemoteBrowserRoutePath('deviceChat', { deviceId });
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
  }, [embeddedStreamWorkspaceId, remoteHeaderSelectedDeviceId, remoteScopeDeviceId, routeDeviceId]);
  const taskChatReturn = useTaskChatReturnStore(state => state.context);
  const activeConversationAgentId = useSessionConversationStore(state =>
    activeRouteSessionId ? state.conversations[activeRouteSessionId]?.agentId : undefined
  );
  const taskReturnScope = resolveTaskChatReturn(taskChatReturn, {
    deviceId: routeDeviceId,
    workspaceId: effectiveRemoteWorkspaceTaskScopeId,
    agentId: normalizeSessionAgentId(activeConversationAgentId) ?? routeRequestedChatAgentId,
    sessionId: activeRouteSessionId,
  });
  const tasksHref = React.useMemo(() => {
    if (typeof window === 'undefined') {
      return '#';
    }
    const url = new URL(window.location.href);
    const deviceId = taskReturnScope?.deviceId || effectiveRemoteDeviceId || '';
    const workspaceId = taskReturnScope?.workspaceId || embeddedStreamWorkspaceId;
    if (deviceId && workspaceId) {
      url.pathname = buildRemoteAccessViewPath(deviceId, workspaceId, {
        page: 'tasks',
        sessionId: null,
      });
    } else if (deviceId) {
      url.pathname = buildRemoteBrowserRoutePath('deviceTasks', { deviceId });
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
  }, [embeddedStreamWorkspaceId, effectiveRemoteDeviceId, taskReturnScope]);
  const canUseWindowedOverlay =
    typeof window !== 'undefined' &&
    !isRemoteScopedLocation() &&
    Boolean((window as any).electronAPI?.avatarMode?.enable);
  const workspaceTaskEntries = React.useMemo(() => {
    const runtimeItems = homeTasks
      .filter(task => !isEmailTriggeredTask(task as unknown as Record<string, unknown>))
      .map(task => {
        const preview = extractTaskPreviewMetadata(task as Record<string, unknown>);
        const managedSource = resolveManagedTaskSource(task);
        const workspaceIconUrl = resolveTaskRailImageUrl(
          resolveWorkspaceIconUrl(managedSource?.workspaceId, managedSource?.companyLogoUrl) ??
            undefined
        );
        const taskName = preview.title || task.name?.trim() || 'Untitled Task';
        const taskSubtitle = preview.subtitle || task.description?.trim() || '';
        const previewImageUrl = resolveTaskRailImageUrl(preview.imageUrl);
        return {
          id: task.id,
          runTaskId: task.id,
          taskName,
          taskSubtitle,
          previewImageUrl,
          thumbImageUrl: workspaceIconUrl,
          isPersonalized: (task as Record<string, unknown>).source === 'personalization',
        };
      });
    const workspaceIconUrl = resolveTaskRailImageUrl(
      resolveWorkspaceIconUrl(selectedWorkspace.id, selectedWorkspace.companyLogoUrl) ?? undefined
    );
    const referenceItems =
      !isDefaultSelectedWorkspace && workspaceReferenceResources.tasks.length > 0
        ? [...workspaceReferenceResources.tasks]
            .filter(task => !isEmailTriggeredTask(task as unknown as Record<string, unknown>))
            .sort((left, right) => {
              const selectedDelta =
                Number(Boolean(right.selected)) - Number(Boolean(left.selected));
              if (selectedDelta !== 0) {
                return selectedDelta;
              }
              return (left.name || '').localeCompare(right.name || '');
            })
            .map(task => ({
              id: task.id,
              runTaskId: task.id,
              taskName: task.name?.trim() || 'Untitled Task',
              taskSubtitle: task.description?.trim() || '',
              previewImageUrl: undefined as string | undefined,
              thumbImageUrl: resolveTaskRailImageUrl(task.icon) ?? workspaceIconUrl,
              isPersonalized: false,
            }))
        : [];
    const mergedItems =
      !isDefaultSelectedWorkspace && referenceItems.length > 0
        ? [...runtimeItems, ...referenceItems]
        : runtimeItems;
    const seenTaskIds = new Set<string>();
    const items = mergedItems.filter(task => {
      if (!task.id || seenTaskIds.has(task.id)) {
        return false;
      }
      seenTaskIds.add(task.id);
      return true;
    });

    return items.slice(0, MAX_WORKSPACE_TASK_RAIL_ITEMS);
  }, [
    homeTasks,
    isDefaultSelectedWorkspace,
    selectedWorkspace.companyLogoUrl,
    selectedWorkspace.id,
    workspaceReferenceResources.tasks,
  ]);
  const [stickyWorkspaceTaskEntries, setStickyWorkspaceTaskEntries] =
    React.useState(workspaceTaskEntries);
  React.useEffect(() => {
    if (workspaceTaskEntries.length === 0) {
      return;
    }
    setStickyWorkspaceTaskEntries(current => {
      const currentSignature = current.map(task => task.id).join('|');
      const nextSignature = workspaceTaskEntries.map(task => task.id).join('|');
      return currentSignature === nextSignature ? current : workspaceTaskEntries;
    });
  }, [workspaceTaskEntries]);
  const effectiveWorkspaceTaskEntries = React.useMemo(
    () =>
      workspaceTaskEntries.length > 0 || !isRemoteScopedLocation()
        ? workspaceTaskEntries
        : stickyWorkspaceTaskEntries,
    [stickyWorkspaceTaskEntries, workspaceTaskEntries]
  );
  const openChatViewForSession = React.useCallback(
    (
      sessionId?: string,
      options?: { mode?: 'text' | 'voice'; forceInApp?: boolean; agentId?: string }
    ) => {
      const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
      const mode = options?.mode === 'voice' ? 'voice' : 'text';
      const forceInApp = options?.forceInApp === true;
      const targetAgentId =
        typeof options?.agentId === 'string' && options.agentId.trim().length > 0
          ? options.agentId.trim()
          : agentId;
      const shouldUseRemoteRoute =
        isRemoteScopedLocation() ||
        (typeof window !== 'undefined' && matchRemoteRoute(window.location.pathname).matched);
      if (trimmedSessionId) {
        if (shouldUseRemoteRoute) {
          if (desktopLiveStream?.streamId) {
            setPreferredRemoteChatSurface(trimmedSessionId, 'desktop');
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
            targetAgentId,
            currentPath:
              typeof window !== 'undefined'
                ? window.location.pathname + window.location.search
                : '',
          });
          navigateToRemoteScopedChatSession(trimmedSessionId, {
            mode,
            agentId: targetAgentId,
            workspaceId: effectiveRemoteWorkspaceTaskScopeId,
            deviceId: effectiveRemoteDeviceId,
          });
          setCurrentView('new-chat');
          return;
        }
        // Desktop overlay mode should stay on New Chat; chat focus/open is handled
        // by the backend deep-link flow and avatar overlay APIs.
        if (canUseWindowedOverlay && !forceInApp) {
          return;
        } else if (typeof window !== 'undefined') {
          try {
            const nextUrl = new URL(
              `/chats/${encodeURIComponent(trimmedSessionId)}`,
              window.location.origin
            );
            nextUrl.searchParams.set('mode', mode === 'voice' ? 'voice' : 'chat');
            window.history.replaceState({}, '', nextUrl);
            window.dispatchEvent(
              new CustomEvent('aglit:remote-url-changed', {
                detail: {
                  href: window.location.href,
                  replace: true,
                },
              })
            );
          } catch (error) {
            console.warn(
              '[NewChatPage] Failed to update URL while opening personalization chat:',
              error
            );
          }
        }
      }
      setCurrentView(canUseWindowedOverlay && !forceInApp ? 'new-chat' : 'chat');
    },
    [
      agentId,
      canUseWindowedOverlay,
      desktopLiveStream,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      setCurrentView,
    ]
  );
  const shouldOpenNewChatAsMiniChat = React.useCallback(
    (): boolean => typeof window !== 'undefined' && isFloatingChatViewport(window),
    []
  );
  const resolveLaunchedAgentName = React.useCallback(
    (launchAgentId: string): string => {
      const normalizedAgentId = launchAgentId.trim();
      const resolvedAgent =
        workspaceAgents.find(candidate => candidate.id === normalizedAgentId) ??
        agents.find(candidate => candidate.id === normalizedAgentId);
      return (
        (normalizedAgentId === agentId ? selectedEmployeeDisplayName.trim() : '') ||
        resolvedAgent?.name?.trim() ||
        'Assistant'
      );
    },
    [agentId, agents, selectedEmployeeDisplayName, workspaceAgents]
  );
  const resolveLaunchedAgentExamplePhrases = React.useCallback(
    (launchAgentId: string): ExamplePhraseWithTags[] => {
      const normalizedAgentId = launchAgentId.trim();
      const resolvedAgent =
        workspaceAgents.find(candidate => candidate.id === normalizedAgentId) ??
        agents.find(candidate => candidate.id === normalizedAgentId);
      return normalizeExamplePhraseList(resolvedAgent?.examplePhrases);
    },
    [agents, workspaceAgents]
  );
  const openLaunchedTextChat = React.useCallback(
    (sessionId: string, launchAgentId: string) => {
      const trimmedSessionId = sessionId.trim();
      const trimmedAgentId = launchAgentId.trim() || agentId;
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
            agentId: trimmedAgentId,
            workspaceId: effectiveRemoteWorkspaceTaskScopeId,
            message: '',
            attachments: null,
            clientMessageId: null,
            dispatchState: 'dispatching',
            createdAt: Date.now(),
          });
        }
        openMiniChat({
          sessionId: trimmedSessionId,
          agentId: trimmedAgentId,
          title: '',
          hasExplicitTitle: false,
          participants: [{ id: trimmedAgentId, name: resolveLaunchedAgentName(trimmedAgentId) }],
          examplePhrases: resolveLaunchedAgentExamplePhrases(trimmedAgentId),
          workspaceId: effectiveRemoteWorkspaceTaskScopeId,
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
        agentId: trimmedAgentId,
      });
    },
    [
      agentId,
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
      const resolvedAgentId = summary.agentId?.trim() || agentId;
      const context = summary.sessionContext as Record<string, unknown> | undefined;
      const recentDeviceId =
        typeof context?.deviceId === 'string' ? context.deviceId : effectiveRemoteDeviceId;
      const recentWorkspaceId =
        typeof context?.workspaceId === 'string'
          ? context.workspaceId
          : effectiveRemoteWorkspaceTaskScopeId;
      if (typeof window !== 'undefined' && !isFloatingChatViewport(window)) {
        setChatsDrawerOpen(false);
        navigateToRemoteScopedChatSession(sessionId, {
          mode: 'text',
          agentId: resolvedAgentId,
          workspaceId: recentWorkspaceId,
          deviceId: recentDeviceId,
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
        agentId: resolvedAgentId,
        title: nextTitle.title,
        hasExplicitTitle: nextTitle.hasExplicitTitle,
        participants: [{ id: resolvedAgentId, name: participantName }],
        taskId,
        workspaceId: recentWorkspaceId,
        deviceId: recentDeviceId,
        returnView: 'new-chat',
      };
      openMiniChat(nextChat);
    },
    [
      agentId,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      openMiniChat,
      setCurrentView,
    ]
  );

  const taskRailItems = React.useMemo(
    () =>
      effectiveWorkspaceTaskEntries
        .map(task => {
          const taskName = task.taskName;
          const suggestionTitle = toTaskSuggestionPrompt(taskName);
          const title = useWorkspaceTaskRailOnly ? taskName : suggestionTitle || '';
          return {
            id: `task-${task.id}`,
            title,
            backgroundImageUrl: task.previewImageUrl,
            thumbUrl: task.thumbImageUrl || task.previewImageUrl,
            icon: ListTodo,
            centerContent: false,
            compact: true,
            isPersonalized: task.isPersonalized,
            disabled: runTaskMutation.isPending || updateTaskMutation.isPending,
            onClick: async () => {
              try {
                const isRemoteWorkspace = isRemoteScopedLocation();
                const resolvedTaskId = task.runTaskId;
                console.log('[NewChatPage] Task rail click', {
                  taskId: task.id,
                  runTaskId: resolvedTaskId,
                  taskName,
                  isRemoteWorkspace,
                  canUseWindowedOverlay,
                });
                if (!resolvedTaskId) {
                  throw new Error(`Workspace task is unavailable: ${task.id}`);
                }
                const runResult = await runTaskMutation.mutateAsync({
                  taskId: resolvedTaskId,
                  triggerSource: 'manual',
                  ...(!isDefaultSelectedWorkspace
                    ? {
                        workspaceId: selectedWorkspace.id,
                        defaultWorkspaceId: selectedWorkspace.id,
                      }
                    : {}),
                  ...(isRemoteWorkspace
                    ? {
                        executionContext: {
                          suppressDesktopFocus: true,
                        },
                      }
                    : {}),
                });
                console.log('[NewChatPage] Task rail run result', {
                  taskId: resolvedTaskId,
                  runId: runResult.runId,
                  responseSessionId: runResult.sessionId ?? null,
                });
                const taskSessionId = getTaskRunSessionIdFromRunResponse(runResult);
                console.log('[NewChatPage] Task rail resolved session', {
                  taskId: resolvedTaskId,
                  runId: runResult.runId,
                  taskSessionId,
                });
                if (taskSessionId) {
                  if (isRemoteWorkspace) {
                    const taskChatAgentId =
                      runResult.agentId || primaryAssistantId || ROOT_AGENT_ID;
                    markOptimisticRemoteSessionActive(
                      taskSessionId,
                      taskChatAgentId,
                      taskName || agentDisplayName
                    );
                    console.log('[NewChatPage] Task rail opening chat view', {
                      taskId: resolvedTaskId,
                      taskSessionId,
                      primaryAssistantId,
                      fallbackAgentId: agentId,
                      taskChatAgentId,
                      path: 'remote-scoped-chat',
                    });
                    openChatViewForSession(taskSessionId, {
                      mode: 'text',
                      forceInApp: false,
                      agentId: taskChatAgentId,
                    });
                  }
                  if (!isRemoteWorkspace) {
                    const syntheticConversation: SessionConversation = {
                      id: taskSessionId,
                      agentId,
                      agentName: taskName || agentDisplayName,
                      sessionPath: '',
                      startTime: new Date(),
                      lastActivity: new Date(),
                      title: taskName || agentDisplayName,
                      messages: [],
                      toolExecutions: [],
                      sessionContext: {
                        providerSettings: {
                          chatProvider: fallbackSessionProvider,
                          chatModel: undefined,
                          visionProvider: fallbackSessionProvider,
                          visionModel: undefined,
                        },
                      } as SessionConversation['sessionContext'],
                    };
                    console.log('[NewChatPage] Task rail requesting session navigation', {
                      taskId: resolvedTaskId,
                      taskSessionId,
                      agentId,
                      provider: fallbackSessionProvider,
                    });
                    requestSessionNavigation({
                      agentId,
                      provider: fallbackSessionProvider,
                      session: syntheticConversation,
                      source: 'manual',
                      createdAt: Date.now(),
                    });
                  }
                } else {
                  console.warn('[NewChatPage] Task launch did not return a sessionId', {
                    taskId: resolvedTaskId,
                    runId: runResult.runId,
                  });
                }
              } catch (error) {
                console.error('[NewChatPage] Failed to launch task:', error);
                showError(`Failed to launch ${taskName}`);
              }
            },
          };
        })
        .filter(item => {
          if (!item.title) {
            return false;
          }
          if (useWorkspaceTaskRailOnly) {
            return true;
          }
          return !isVagueSuggestionTaskTitle(item.title);
        }),
    [
      agentDisplayName,
      agentId,
      fallbackSessionProvider,
      markOptimisticRemoteSessionActive,
      openChatViewForSession,
      requestSessionNavigation,
      runTaskMutation,
      selectedWorkspace,
      showError,
      updateTaskMutation.isPending,
      useWorkspaceTaskRailOnly,
      effectiveWorkspaceTaskEntries,
    ]
  );
  const taskRailItemsSignature = React.useMemo(
    () => taskRailItems.map(item => item.id).join('|'),
    [taskRailItems]
  );
  React.useEffect(() => {
    if (!import.meta.env.DEV || import.meta.env.VITE_AGLIT_DEBUG_TASK_RAIL !== '1') {
      return;
    }
    console.log(
      '[desktop new chat tasks] final task rail',
      JSON.stringify({
        hasRoutedWorkspaceScope,
        workspaceId: !isDefaultSelectedWorkspace
          ? canonicalSelectedWorkspaceId
          : selectedWorkspace.id,
        workspaceKind: isDefaultSelectedWorkspace ? 'default' : 'managed',
        rawTaskIds: tasks.map(task => task.id),
        homeTaskIds: homeTasks.map(task => task.id),
        workspaceTaskEntries: effectiveWorkspaceTaskEntries.map(task => ({
          id: task.id,
          taskName: task.taskName,
          runTaskId: task.runTaskId,
        })),
        taskRailItemIds: taskRailItems.map(item => item.id),
        stickyWorkspaceTaskEntryIds: stickyWorkspaceTaskEntries.map(task => task.id),
        useWorkspaceTaskRailOnly,
      })
    );
  }, [
    canonicalSelectedWorkspaceId,
    hasRoutedWorkspaceScope,
    homeTasks,
    selectedWorkspace,
    stickyWorkspaceTaskEntries,
    taskRailItems,
    tasks,
    useWorkspaceTaskRailOnly,
    effectiveWorkspaceTaskEntries,
  ]);
  const agentExamplePhraseRailItems = React.useMemo<AglitCardRailItem[]>(() => {
    if (!isDefaultSelectedWorkspace) {
      const seen = new Set<string>();
      const workspacePhraseItems: AglitCardRailItem[] = [];
      type WorkspacePhraseSource = {
        agentId: string;
        examplePhrases?: unknown;
        fallbackPhrases?: readonly string[];
      };
      const orderedAgents =
        workspaceAgents.length > 0 ? workspaceAgents : selectedAssistant ? [selectedAssistant] : [];
      const unresolvedResourcePhraseSources: WorkspacePhraseSource[] =
        orderedAgents.length === 0
          ? workspaceReferenceResources.agents.map(resource => ({
              agentId: resource.id,
              examplePhrases: resource.examplePhrases,
              fallbackPhrases:
                !isRemoteReferenceWorkspace && resource.id === primaryAssistantId
                  ? selectedWorkspace.primaryAssistantExamplePhrases
                  : undefined,
            }))
          : [];
      const phraseSources: WorkspacePhraseSource[] =
        orderedAgents.length > 0
          ? orderedAgents.map(workspaceAgent => ({
              agentId: workspaceAgent.id,
              examplePhrases: workspaceAgent.examplePhrases,
              fallbackPhrases:
                !isRemoteReferenceWorkspace && workspaceAgent.id === primaryAssistantId
                  ? selectedWorkspace.primaryAssistantExamplePhrases
                  : undefined,
            }))
          : [
              {
                agentId: primaryAssistantId || selectedAssistantId || ROOT_AGENT_ID,
                examplePhrases: undefined,
                fallbackPhrases: isRemoteReferenceWorkspace
                  ? undefined
                  : selectedWorkspace.primaryAssistantExamplePhrases,
              },
              ...unresolvedResourcePhraseSources,
            ];

      for (const phraseSource of phraseSources) {
        const phrases = collectExamplePhraseStrings(
          undefined,
          phraseSource.examplePhrases,
          phraseSource.fallbackPhrases
        );

        for (const phrase of phrases) {
          const normalizedKey = `${phraseSource.agentId}:${phrase.trim().toLowerCase()}`;
          if (!phrase.trim() || seen.has(normalizedKey)) {
            continue;
          }
          seen.add(normalizedKey);
          const providerOverride = resolveProviderOverrideFromPhrase(phrase);
          workspacePhraseItems.push({
            id: `agent-example-phrase-${phraseSource.agentId}-${workspacePhraseItems.length}`,
            title: buildTryPhraseLabel('Try saying', phrase, MAX_RAIL_EXAMPLE_PHRASE_CHARS),
            icon: providerOverride ? Terminal : undefined,
            compact: true,
            onClick: () => {
              handleExamplePhraseClickRef.current?.({
                message: phrase,
                targetAgentId: phraseSource.agentId,
                ...(providerOverride ? { provider: providerOverride } : {}),
              });
            },
          });
        }
      }

      return workspacePhraseItems;
    }

    const basePhrases = agentExamplePhrases;
    const seen = new Set(basePhrases.map(phrase => phrase.trim().toLowerCase()));
    const collectUniqueProviderPhrases = (phrases: readonly string[]): string[] =>
      phrases.filter(phrase => {
        const normalized = phrase.trim().toLowerCase();
        if (!normalized || seen.has(normalized)) {
          return false;
        }
        if (!resolveProviderOverrideFromPhrase(phrase)) {
          return false;
        }
        seen.add(normalized);
        return true;
      });
    const extraCliPhrases = collectUniqueProviderPhrases(detectedCliExamplePhrases);
    const phrases = [...basePhrases, ...extraCliPhrases];
    return phrases.map((phrase, index) => {
      const providerOverride = resolveProviderOverrideFromPhrase(phrase);
      return {
        id: `agent-example-phrase-${agentId}-${index}`,
        title: buildTryPhraseLabel('Try saying', phrase, MAX_RAIL_EXAMPLE_PHRASE_CHARS),
        icon: providerOverride ? Terminal : undefined,
        compact: true,
        onClick: () => {
          handleExamplePhraseClickRef.current?.({
            message: phrase,
            ...(providerOverride ? { provider: providerOverride } : {}),
          });
        },
      };
    });
  }, [
    agentExamplePhrases,
    agentId,
    detectedCliExamplePhrases,
    primaryAssistantId,
    isRemoteReferenceWorkspace,
    selectedAssistant,
    selectedWorkspace,
    workspaceAgents,
  ]);
  void agentExamplePhraseRailItems;

  const nextSuggestionBatchKey = React.useCallback(
    (prefix: string) =>
      `${prefix}-${Date.now().toString(36)}-${suggestionBatchCounterRef.current++}`,
    []
  );
  const buildSuggestionBatch = React.useCallback(
    (photos: readonly SampledLibraryPhoto[], batchKey: string) =>
      buildSuggestionFeedBatch(
        {
          batchKey,
          personalization: combinedPersonalization,
          photos: [...photos],
          taskItems: [],
        },
        selection => {
          handleExamplePhraseClickRef.current?.(selection);
        }
      ),
    [combinedPersonalization]
  );
  const buildRandomSuggestionBatch = React.useCallback(
    (photos: readonly SampledLibraryPhoto[], batchKey: string) =>
      buildRandomSuggestionRailItems(
        {
          photos: [...photos],
          taskItems: [],
        },
        selection => {
          handleExamplePhraseClickRef.current?.(selection);
        },
        batchKey
      ),
    []
  );
  const refreshRandomSuggestions = React.useCallback(
    async (options?: { prioritizeLibraryPhotos?: boolean }) => {
      const prioritizeLibraryPhotos = options?.prioritizeLibraryPhotos === true;
      const requestId = ++suggestionRefreshRequestIdRef.current;
      if (useWorkspaceTaskRailOnly) {
        setSuggestionRailItems([]);
        return;
      }

      try {
        const shouldSamplePhotos = prioritizeLibraryPhotos === true;
        const firstBatch = shouldSamplePhotos
          ? await sampleLibraryPhotos(SUGGESTION_BATCH_PHOTO_COUNT)
          : [];
        if (suggestionRefreshRequestIdRef.current !== requestId) {
          return;
        }
        const firstMergedPhotos = mergeSampledPhotoLists(firstBatch);
        if (firstBatch.length === 0 && firstMergedPhotos.length === 0) {
          console.warn('[NewChatPage] No sampled photos available for suggestion refresh.', {
            selectedWorkspaceId: selectedWorkspace.id,
            selectedWorkspaceKind: isDefaultSelectedWorkspace ? 'default' : 'managed',
            forcedReferenceId: forcedReferenceId ?? null,
            remoteScoped: isRemoteScopedLocation(),
          });
        }
        setSampledLibraryPhotos(firstMergedPhotos);
        const firstItems =
          prioritizeLibraryPhotos === false
            ? buildSuggestionBatch(
                firstBatch.length > 0 ? firstBatch : firstMergedPhotos,
                nextSuggestionBatchKey('refresh-0')
              )
            : buildRandomSuggestionBatch(
                firstBatch.length > 0 ? firstBatch : firstMergedPhotos,
                nextSuggestionBatchKey('refresh-random-0')
              );
        setSuggestionRailItems(firstItems.slice(0, MAX_SUGGESTION_RAIL_ITEMS));

        if (!shouldSamplePhotos || INITIAL_SUGGESTION_BATCH_COUNT <= 1) {
          return;
        }

        void Promise.all(
          Array.from({ length: INITIAL_SUGGESTION_BATCH_COUNT - 1 }, () =>
            sampleLibraryPhotos(SUGGESTION_BATCH_PHOTO_COUNT)
          )
        )
          .then(extraBatches => {
            if (suggestionRefreshRequestIdRef.current !== requestId) {
              return;
            }
            const mergedPhotos = mergeSampledPhotoLists(firstBatch, ...extraBatches);
            setSampledLibraryPhotos(mergedPhotos);
            const extraItems = extraBatches.flatMap((batch, index) =>
              buildRandomSuggestionBatch(
                batch.length > 0 ? batch : mergedPhotos,
                nextSuggestionBatchKey(`refresh-random-${index + 1}`)
              )
            );
            setSuggestionRailItems(current => {
              if (current.length >= MAX_SUGGESTION_RAIL_ITEMS) {
                return current;
              }
              const remainingSlots = MAX_SUGGESTION_RAIL_ITEMS - current.length;
              return [...current, ...extraItems.slice(0, remainingSlots)];
            });
          })
          .catch(error => {
            console.warn('[NewChatPage] Deferred suggestion batch failed:', error);
          });
      } catch (error) {
        console.error('[NewChatPage] Failed to sample library photos:', error);
        showError(error instanceof Error ? error.message : 'Failed to load random photo tasks.');
      }
    },
    [
      appendingSuggestionBatchRef,
      buildRandomSuggestionBatch,
      buildSuggestionBatch,
      forcedReferenceId,
      nextSuggestionBatchKey,
      selectedWorkspace.id,
      isDefaultSelectedWorkspace,
      showError,
      suggestionRefreshRequestIdRef,
      useWorkspaceTaskRailOnly,
    ]
  );

  React.useEffect(() => {
    refreshRandomSuggestionsRef.current = refreshRandomSuggestions;
  }, [refreshRandomSuggestions]);

  React.useEffect(() => {
    let cancelled = false;

    if (isRemoteScopedLocation()) {
      setDetectedCliExamplePhrases([]);
      return;
    }

    const loadInstalledCliSuggestions = async () => {
      try {
        const response = await typedApi.call<{
          success?: boolean;
          installation?: {
            claudeCliPath?: string | null;
            codexCliPath?: string | null;
            geminiCliPath?: string | null;
          };
        }>({
          method: 'GET',
          path: '/system/installation-info',
        });

        if (cancelled) {
          return;
        }

        const installation = response?.installation;
        const installedProviders: InstalledProviderCli[] = [];
        if (typeof installation?.codexCliPath === 'string' && installation.codexCliPath.trim()) {
          installedProviders.push('codex');
        }
        if (typeof installation?.claudeCliPath === 'string' && installation.claudeCliPath.trim()) {
          installedProviders.push('claude');
        }
        if (typeof installation?.geminiCliPath === 'string' && installation.geminiCliPath.trim()) {
          installedProviders.push('gemini');
        }

        const phrase = buildRandomCliPotatoPhrase(installedProviders);
        setDetectedCliExamplePhrases(phrase ? [phrase] : []);
      } catch (error) {
        if (!cancelled) {
          console.warn('[NewChatPage] Failed to load CLI installation info:', error);
          setDetectedCliExamplePhrases([]);
        }
      }
    };

    void loadInstalledCliSuggestions();

    return () => {
      cancelled = true;
    };
  }, []);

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

    const workspaceId =
      effectiveRemoteWorkspaceTaskScopeId ||
      (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined);
    const deviceId = getRemoteDeviceId();
    const scopedAuthSessionId = getPublicChatAuthSessionId()?.trim() || '';
    const existingSessionToken = getRemoteSessionToken()?.trim() || '';
    const existingSessionId = getRemoteSessionId()?.trim() || '';
    if (
      existingSessionToken.length > 0 &&
      existingSessionId.length > 0 &&
      scopedAuthSessionId.length > 0 &&
      hasMobileRemoteAuthMaterial(deviceId)
    ) {
      await ensureRemoteScopedEncryptionReady('reuse-mobile-bootstrap');
      console.log('[NewChatPage] ensureRemoteScopedSession:reuse-mobile-bootstrap', {
        hasSessionToken: true,
        hasSessionId: true,
        hasScopedAuthSession: true,
        mobileAuthMaterial: true,
        authReady: isRemoteAccessAuthReady(),
      });
      return;
    }
    const [existingSigningKey, existingEncryptionKey] = await Promise.all([
      runtimeAPI.hasSecuritySigningKey().catch(() => false),
      runtimeAPI.hasSecurityEncryptionKey().catch(() => false),
    ]);
    if (
      existingSessionToken.length > 0 &&
      scopedAuthSessionId.length > 0 &&
      existingSigningKey &&
      existingEncryptionKey &&
      isRemoteAccessAuthReady()
    ) {
      await ensureRemoteScopedEncryptionReady('reuse');
      console.log('[NewChatPage] ensureRemoteScopedSession:reuse', {
        authReady: isRemoteAccessAuthReady(),
        hasSessionToken: existingSessionToken.length > 0,
        hasSessionId: existingSessionId.length > 0,
        hasScopedAuthSession: scopedAuthSessionId.length > 0,
        hasSigningKey: existingSigningKey,
        hasEncryptionKey: existingEncryptionKey,
      });
      return;
    }

    const clientInstanceId = getRemoteSessionClientId();

    console.log('[NewChatPage] ensureRemoteScopedSession:authenticate:start', {
      workspaceId: workspaceId ?? null,
      deviceId: deviceId ?? null,
      hasScopedAuthSession: scopedAuthSessionId.length > 0,
      hasExistingSessionToken: existingSessionToken.length > 0,
      hasExistingSessionId: existingSessionId.length > 0,
      hasExistingSigningKey: existingSigningKey,
      hasExistingEncryptionKey: existingEncryptionKey,
      authReady: isRemoteAccessAuthReady(),
    });
    const result = await runtimeAPI.authenticateAndCommitSecurityBootstrap({
      clientInstanceId,
      logPrefix: '[NewChatPage]',
      request: async authBody => {
        const { ok, payload } = await authenticateRemoteSurface({
          workspaceId,
          deviceId,
          headers: deviceId ? { 'X-Aglit-Device-Label': `remote-device:${deviceId}` } : undefined,
          body: {
            ...authBody,
            ...(workspaceId ? { workspaceId } : {}),
            ...(deviceId ? { deviceId } : {}),
          },
        });
        if (!ok || payload?.authenticated !== true) {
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
      workspaceId: workspaceId ?? null,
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
        workspaceId:
          effectiveRemoteWorkspaceTaskScopeId ||
          (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined),
      });
      if (isRemoteScopedLocation()) {
        await ensureRemoteScopedSession();
      }
      const resolvedAutoApproveTools =
        typeof options?.autoApproveTools === 'boolean' ? options.autoApproveTools : false;
      const resolvedInitAgentId = workspaceLaunchAgentId || sessionLaunchAgentId;
      if (
        !resolvedInitAgentId ||
        (!isDefaultSelectedWorkspace && resolvedInitAgentId === ROOT_AGENT_ID)
      ) {
        throw new Error('The workspace assistant is still loading. Please try again.');
      }
      console.log('[NewChatPage] initSession:start', {
        agentId: resolvedInitAgentId,
        workspaceId:
          effectiveRemoteWorkspaceTaskScopeId ||
          (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined),
        options: options ?? null,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      const initSessionParams = {
        agentId: resolvedInitAgentId,
        workspaceId:
          effectiveRemoteWorkspaceTaskScopeId ||
          (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined),
        userInitiated: true as const,
        autoApproveTools: resolvedAutoApproveTools,
        ...(typeof options?.focus === 'boolean' ? { focus: options.focus } : {}),
        ...(options?.provider ? { provider: options.provider } : {}),
      };
      const result = await runtimeAPI.initSession(initSessionParams);
      console.log('[NewChatPage] initSession:result', {
        agentId: resolvedInitAgentId,
        success: result.success,
        sessionId: result.sessionId,
        error: result.error,
        provider: result.provider,
        model: result.model,
        chatContext: runtimeAPI.getContext(),
      });
      writeDevNewChatDebug({
        stage: 'initSession',
        agentId: resolvedInitAgentId,
        result,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      if (!result.success || !result.sessionId?.trim()) {
        throw new Error(result.error || 'Failed to initialize chat session');
      }
      const normalizedSessionId = result.sessionId.trim();
      const resolvedSessionAgentId = normalizeSessionAgentId(result.agentId) ?? resolvedInitAgentId;
      if (resolvedSessionAgentId) {
        createdSessionAgentIdsRef.current[normalizedSessionId] = resolvedSessionAgentId;
      }
      return normalizedSessionId;
    },
    [
      ensureRemoteScopedSession,
      effectiveRemoteWorkspaceTaskScopeId,
      isDefaultSelectedWorkspace,
      selectedWorkspace,
      sessionLaunchAgentId,
      workspaceLaunchAgentId,
      writeDevNewChatDebug,
    ]
  );

  const createSessionForAgent = React.useCallback(
    async (
      targetAgentId: string,
      options?: {
        autoApproveTools?: boolean;
        provider?: 'codex' | 'claude' | 'gemini';
      }
    ): Promise<string> => {
      if (isRemoteScopedLocation()) {
        await ensureRemoteScopedSession();
      }
      const resolvedAutoApproveTools =
        typeof options?.autoApproveTools === 'boolean' ? options.autoApproveTools : false;
      console.log('[NewChatPage] initSessionForAgent:start', {
        targetAgentId,
        workspaceId:
          effectiveRemoteWorkspaceTaskScopeId ||
          (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined),
        options: options ?? null,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      const result = await runtimeAPI.initSession({
        agentId: targetAgentId,
        workspaceId:
          effectiveRemoteWorkspaceTaskScopeId ||
          (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined),
        userInitiated: true,
        autoApproveTools: resolvedAutoApproveTools,
        ...(options?.provider ? { provider: options.provider } : {}),
      });
      console.log('[NewChatPage] initSessionForAgent:result', {
        targetAgentId,
        success: result.success,
        sessionId: result.sessionId,
        error: result.error,
        provider: result.provider,
        model: result.model,
        chatContext: runtimeAPI.getContext(),
      });
      writeDevNewChatDebug({
        stage: 'initSessionForAgent',
        targetAgentId,
        result,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      if (!result.success || !result.sessionId?.trim()) {
        throw new Error(result.error || 'Failed to initialize chat session');
      }
      const normalizedSessionId = result.sessionId.trim();
      createdSessionAgentIdsRef.current[normalizedSessionId] =
        normalizeSessionAgentId(result.agentId) ?? targetAgentId;
      return normalizedSessionId;
    },
    [
      effectiveRemoteWorkspaceTaskScopeId,
      ensureRemoteScopedSession,
      isDefaultSelectedWorkspace,
      selectedWorkspace,
      writeDevNewChatDebug,
    ]
  );

  const buildAttachmentPayloadFromPending = React.useCallback(
    async (attachment: PendingAttachmentState): Promise<AttachmentPayload> => {
      const base64 = await useAttachmentStore.getState().readAttachmentAsBase64(attachment.file);
      return {
        ...attachment,
        name: attachment.name || attachment.file.name || 'attachment',
        mimeType: attachment.mimeType || attachment.file.type || 'application/octet-stream',
        size: attachment.size ?? attachment.file.size,
        base64,
        localUri: attachment.previewUrl ?? undefined,
      };
    },
    []
  );

  const buildSampledPhotoAttachment = React.useCallback(
    async (
      photo: SampledLibraryPhoto
    ): Promise<{ pending: PendingAttachmentState; payload: AttachmentPayload }> => {
      const fallbackMimeType = inferImageMimeType(photo.filePath);
      const fileName = fileNameFromPath(photo.filePath);
      const candidateSources = resolveSampledPhotoFetchCandidates(photo, agentId);

      let file: File | null = null;
      let lastFetchError: string | null = null;
      for (const candidate of candidateSources) {
        if (candidate.startsWith('data:')) {
          file = decodeDataUrlToFile(candidate, fileName, fallbackMimeType);
          break;
        }
        try {
          const response = await fetch(candidate);
          if (!response.ok) {
            lastFetchError = `${response.status}`;
            continue;
          }
          const blob = await response.blob();
          const mimeType = blob.type || fallbackMimeType;
          file = new File([blob], fileName, { type: mimeType });
          break;
        } catch (error) {
          lastFetchError = error instanceof Error ? error.message : String(error);
        }
      }

      if (!file) {
        throw new Error(
          `Failed to load sampled photo attachment from available sources${lastFetchError ? ` (${lastFetchError})` : ''}`
        );
      }
      const mimeType = file.type || fallbackMimeType;
      const pending: PendingAttachmentState = {
        file,
        previewUrl: URL.createObjectURL(file),
        name: file.name,
        mimeType,
        size: file.size,
      };
      return {
        pending,
        payload: await buildAttachmentPayloadFromPending(pending),
      };
    },
    [agentId, buildAttachmentPayloadFromPending]
  );

  const ensureDraftSession = React.useCallback(async (): Promise<string | null> => {
    if (draftSessionId) {
      return draftSessionId;
    }
    if (draftSessionPromiseRef.current) {
      return draftSessionPromiseRef.current;
    }

    const promise = (async () => {
      setInitializingSession(true);
      try {
        const nextSessionId = await createSession();
        const attachmentStore = useAttachmentStore.getState();
        const pendingAttachmentState = attachmentStore.getPendingAttachments(
          PENDING_NEW_CHAT_SESSION_KEY
        );
        if (pendingAttachmentState.length > 0) {
          attachmentStore.addPendingAttachments(nextSessionId, pendingAttachmentState);
          attachmentStore.clearPendingAttachment(PENDING_NEW_CHAT_SESSION_KEY);
        }
        setDraftSessionId(nextSessionId);
        return nextSessionId;
      } catch (error) {
        console.error('[NewChatPage] Failed to create draft session:', error);
        showError('Failed to start a new chat session.');
        return null;
      } finally {
        setInitializingSession(false);
        draftSessionPromiseRef.current = null;
      }
    })();

    draftSessionPromiseRef.current = promise;
    return promise;
  }, [createSession, draftSessionId, showError]);

  React.useEffect(() => {
    const shouldAutostartDesktopStream =
      (isRemoteScopedLocation() && !isElectronDesktopContext()) ||
      (canUseWindowedOverlay && !isElectronDefaultStreamOnlySession(streamOnlySessionId));
    if (
      !canStartWorkspaceStreams ||
      (isRemoteScopedRoute && !deviceDesktopAgentId) ||
      !shouldAutostartDesktopStream ||
      (!isRemoteScopedLocation() && concreteRouteSessionId) ||
      !agentId ||
      !remoteScopedChatAgentReady ||
      (isRemoteScopedRoute && !remoteScopedAgentReady)
    ) {
      return;
    }
    const autostartDeviceId = effectiveRemoteDeviceId || '';
    const autostartWorkspaceId =
      effectiveRemoteWorkspaceTaskScopeId ||
      (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined);
    const autostartAgentId = sessionLaunchAgentId || agentId;
    const autostartKey = [
      autostartAgentId,
      autostartDeviceId || 'device',
      autostartWorkspaceId || 'workspace',
      isRemoteScopedLocation()
        ? streamOnlySessionId || 'stream-only'
        : concreteRouteSessionId || 'draft',
    ].join(':');
    const autostartLeaseKey = getDesktopAutostartLeaseKey({
      agentId: autostartAgentId,
      deviceId: autostartDeviceId,
      workspaceId: autostartWorkspaceId,
    });
    const autostartLeaseOwnerId = desktopAutostartOwnerIdRef.current;
    if (desktopStreamAutostartSessionRef.current === autostartKey) {
      return;
    }
    if (!acquireDesktopAutostartLease(autostartLeaseKey, autostartLeaseOwnerId)) {
      debugNewChatStreams('desktop-autostart-lease-skipped', {
        autostartKey,
        autostartDeviceId,
        autostartWorkspaceId: autostartWorkspaceId ?? null,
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
        if (isRemoteScopedRoute && !remoteScopedDesktopStreamAuthReady) {
          console.log('[NewChatPage] desktop autostart waiting for remote session bootstrap', {
            remoteScopedAgentReady,
            remoteScopedDesktopStreamAuthReady,
            hasMobileRemoteAuthMaterial: hasMobileRemoteAuthMaterial(routeDeviceId),
          });
          await ensureRemoteScopedSession();
        }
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
        const targetAgentId = isRemoteScopedRoute
          ? deviceDesktopAgentId
          : getCreatedSessionAgentId(sessionId, sessionLaunchAgentId || agentId) ||
            routeChatAgentId ||
            sessionLaunchAgentId ||
            agentId;
        if (!targetAgentId) return null;
        markOptimisticRemoteSessionActive(sessionId, targetAgentId, agentDisplayName);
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
            agentId: targetAgentId,
            timestamp: optimisticNow,
            createdAt: optimisticNow,
            updatedAt: optimisticNow,
            status: 'running',
            type: 'desktop',
          },
          targetAgentId
        );
        setPreservedStreamSessionId(sessionId);
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, optimisticStreamId));
        if (isRemoteScopedLocation()) {
          try {
            await runtimeAPI.checkAuth(sessionId, autostartWorkspaceId ?? undefined);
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
              agentId: targetAgentId,
              ...(autostartDeviceId ? { deviceId: autostartDeviceId } : {}),
            },
            query: {
              ...(autostartWorkspaceId ? { workspaceId: autostartWorkspaceId } : {}),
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
            agentId: targetAgentId,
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
          targetAgentId
        );
        await upsertLiveStreamMetadata({
          sessionId,
          agentId: targetAgentId,
          workspaceId: autostartWorkspaceId,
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
    agentId,
    agentDisplayName,
    canUseWindowedOverlay,
    configuredDesktopStream,
    desktopAutostartLeaseRetryVersion,
    deviceDesktopAgentId,
    desktopLiveStream?.status,
    desktopLiveStream?.streamId,
    ensureDraftSession,
    ensureRemoteScopedSession,
    getCreatedSessionAgentId,
    isDefaultSelectedWorkspace,
    isElectronDefaultStreamOnlySession,
    canStartWorkspaceStreams,
    isRemoteScopedRoute,
    remoteScopedChatAgentReady,
    remoteScopedAgentReady,
    remoteScopedDesktopStreamAuthReady,
    effectiveRemoteDeviceId,
    effectiveRemoteWorkspaceTaskScopeId,
    routeChatAgentId,
    selectedWorkspace.id,
    sessionLaunchAgentId,
    streamOnlySessionId,
    concreteRouteSessionId,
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
      if (!sessionId || !agentId) {
        if (!shouldSuppressErrorToast) {
          showError('Unable to start the desktop stream.');
        }
        return null;
      }
      const targetAgentId = isRemoteScopedRoute
        ? deviceDesktopAgentId
        : getCreatedSessionAgentId(sessionId, sessionLaunchAgentId || agentId) ||
          routeChatAgentId ||
          sessionLaunchAgentId ||
          agentId;
      if (!targetAgentId) return null;
      const deviceId = effectiveRemoteDeviceId;
      const workspaceId =
        effectiveRemoteWorkspaceTaskScopeId ||
        (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined);
      const shouldUseAutostartLease =
        shouldSuppressErrorToast && (!concreteRouteSessionId || isRemoteScopedRoute);
      const autostartLeaseKey = shouldUseAutostartLease
        ? getDesktopAutostartLeaseKey({
            agentId,
            deviceId: deviceId || '',
            workspaceId,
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
          workspaceId: workspaceId ?? null,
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
              agentId: targetAgentId,
              timestamp: now,
              createdAt: now,
              updatedAt: now,
              status: 'running',
              type: 'desktop',
            },
            targetAgentId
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
              agentId: targetAgentId,
              ...(deviceId ? { deviceId } : {}),
            },
            query: {
              ...(workspaceId ? { workspaceId } : {}),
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
            agentId: targetAgentId,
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
          targetAgentId
        );
        await upsertLiveStreamMetadata({
          sessionId,
          agentId: targetAgentId,
          workspaceId,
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
      agentId,
      concreteRouteSessionId,
      configuredDesktopStream,
      desktopLiveStream,
      deviceDesktopAgentId,
      draftSessionId,
      ensureDraftSession,
      forceHydrateLiveStreams,
      getCreatedSessionAgentId,
      isDefaultSelectedWorkspace,
      preservedStreamSessionId,
      effectiveRemoteDeviceId,
      effectiveRemoteWorkspaceTaskScopeId,
      isRemoteScopedRoute,
      routeChatAgentId,
      selectedWorkspace.id,
      setSelectedLiveStream,
      sessionLaunchAgentId,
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
    const workspaceId =
      effectiveRemoteWorkspaceTaskScopeId ||
      (!isDefaultSelectedWorkspace ? selectedWorkspace.id : '');
    const autostartKey = [
      agentId || 'agent',
      deviceId || 'device',
      workspaceId || 'workspace',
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
    agentId,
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
      !agentId ||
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
    const workspaceId =
      effectiveRemoteWorkspaceTaskScopeId ||
      (!isDefaultSelectedWorkspace ? selectedWorkspace.id : '');
    const retryKey = [
      agentId,
      deviceId || 'device',
      workspaceId || 'workspace',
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
    agentId,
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
      if (!sessionId || !agentId) {
        console.warn('[NewChatPage] Unable to start configured workspace stream without session.', {
          streamId: stream.id,
          streamName: getConfiguredStreamLabel(stream),
        });
        return false;
      }
      const targetAgentId =
        getCreatedSessionAgentId(sessionId, sessionLaunchAgentId || agentId) ||
        routeChatAgentId ||
        sessionLaunchAgentId ||
        agentId;
      const workspaceId =
        effectiveRemoteWorkspaceTaskScopeId ||
        (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined);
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
              agentId: targetAgentId,
              hiddenFromConversation: true,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
              workspaceId,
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
              agentId: targetAgentId,
              hiddenFromConversation: true,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
              workspaceId,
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
              agentId: targetAgentId,
              hiddenFromConversation: true,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
              workspaceId,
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
              agentId: targetAgentId,
              hiddenFromConversation: true,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
              workspaceId,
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
              agentId: targetAgentId,
              hiddenFromConversation: true,
              sessionId,
              source: 'user',
              userHidden: true,
              userInitiated: true,
              workspaceId,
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
            buildConfiguredStreamPlaceholder(stream, outputSessionId, targetAgentId, {
              streamId: terminalStreamId,
              windowId: terminalStreamId,
            }),
            targetAgentId
          );
          await upsertLiveStreamMetadata({
            sessionId: outputSessionId,
            agentId: targetAgentId,
            workspaceId,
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
                  agentId: targetAgentId,
                  hiddenFromConversation: true,
                  sessionId,
                  source: 'user',
                  userHidden: true,
                  userInitiated: true,
                  workspaceId,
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
          forceHydrateLiveStreams(outputSessionId, targetAgentId);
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
                agentId: targetAgentId,
                hiddenFromConversation: true,
                sessionId,
                source: 'user',
                userHidden: true,
                userInitiated: true,
                workspaceId,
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
                agentId: targetAgentId,
                hiddenFromConversation: true,
                sessionId,
                source: 'user',
                userHidden: true,
                userInitiated: true,
                workspaceId,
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
                agentId: targetAgentId,
                hiddenFromConversation: true,
                sessionId,
                source: 'user',
                userHidden: true,
                userInitiated: true,
                workspaceId,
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
            forceHydrateLiveStreams(outputSessionId, targetAgentId);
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
            buildConfiguredStreamPlaceholder(stream, outputSessionId, targetAgentId, {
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
            targetAgentId
          );
          await upsertLiveStreamMetadata({
            sessionId: outputSessionId,
            agentId: targetAgentId,
            workspaceId,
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
          forceHydrateLiveStreams(outputSessionId, targetAgentId);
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
                agentId: targetAgentId,
                hiddenFromConversation: true,
                sessionId,
                source: 'user',
                userHidden: true,
                userInitiated: true,
                workspaceId,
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
                  agentId: targetAgentId,
                  hiddenFromConversation: true,
                  sessionId,
                  source: 'user',
                  userHidden: true,
                  userInitiated: true,
                  workspaceId,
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
                  agentId: targetAgentId,
                  hiddenFromConversation: true,
                  sessionId,
                  source: 'user',
                  userHidden: true,
                  userInitiated: true,
                  workspaceId,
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
                buildConfiguredStreamPlaceholder(stream, outputSessionId, targetAgentId, {
                  streamId,
                  windowId,
                  timestamp: now,
                  createdAt: now,
                  updatedAt: now,
                }),
                targetAgentId
              );
              await upsertLiveStreamMetadata({
                sessionId: outputSessionId,
                agentId: targetAgentId,
                workspaceId,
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
        forceHydrateLiveStreams(outputSessionId, targetAgentId);
        return true;
      } catch (error) {
        console.warn('[NewChatPage] Failed to start configured workspace stream:', error);
        setLaunchState('error');
        return false;
      }
    },
    [
      activeRouteSessionId,
      agentId,
      ensureDraftSession,
      getCreatedSessionAgentId,
      hasConfiguredWorkspaceStreams,
      handleFocusLiveStream,
      handleFocusedDesktopAction,
      handleSelectLiveStreamTile,
      isDefaultSelectedWorkspace,
      liveStreams,
      effectiveRemoteWorkspaceTaskScopeId,
      routeChatAgentId,
      selectedWorkspace.id,
      sessionLaunchAgentId,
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
    agentId,
    activeRouteSessionId,
    canAutostartConfiguredWorkspaceStreams,
    concreteRouteSessionId,
    desktopStreamStartState,
    draftSessionId,
    getCreatedSessionAgentId,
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
          agentId,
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
    [agentId, todoSessionId]
  );

  React.useEffect(() => {
    mobileComposerDraftStorageKeyRef.current = mobileComposerDraftStorageKey;
    const storedDraft = readMobileComposerDraft(mobileComposerDraftStorageKey);
    if (storedDraft || !mobileComposerDraftStorageKey) {
      setDraft(storedDraft);
    } else {
      const requestedStorageKey = mobileComposerDraftStorageKey;
      void requestMobileComposerDraftFromNative(requestedStorageKey).then(restoredDraft => {
        if (
          mobileComposerDraftStorageKeyRef.current === requestedStorageKey &&
          restoredDraft !== null
        ) {
          setDraft(restoredDraft);
        }
      });
    }
    setDraftSessionId(null);
    setQueuedMessages([]);
    setSuggestionRailItems([]);
    setSampledLibraryPhotos([]);
    lastPersonalizationUpdateRef.current = null;
    autoRefreshedWorkspaceIdRef.current = null;
    draftSessionPromiseRef.current = null;
  }, [mobileComposerDraftStorageKey, selectedWorkspace.id]);

  React.useEffect(() => {
    if (!todoSessionId) {
      return;
    }
    void refreshQueuedMessages(todoSessionId);
  }, [refreshQueuedMessages, todoSessionId]);

  React.useEffect(() => {
    if (useWorkspaceTaskRailOnly) {
      setSuggestionRailItems([]);
      return;
    }
    if (autoRefreshedWorkspaceIdRef.current === selectedWorkspace.id) {
      return;
    }
    autoRefreshedWorkspaceIdRef.current = selectedWorkspace.id;
    void refreshRandomSuggestionsRef.current?.();
  }, [selectedWorkspace.id, useWorkspaceTaskRailOnly]);

  React.useEffect(() => {
    if (
      isDefaultSelectedWorkspace ||
      useWorkspaceTaskRailOnly ||
      effectiveWorkspaceTaskEntries.length === 0
    ) {
      return;
    }
    void refreshRandomSuggestionsRef.current?.({ prioritizeLibraryPhotos: false });
  }, [
    isDefaultSelectedWorkspace,
    taskRailItemsSignature,
    useWorkspaceTaskRailOnly,
    effectiveWorkspaceTaskEntries.length,
  ]);

  React.useEffect(() => {
    if (useWorkspaceTaskRailOnly) {
      return;
    }
    const updatedAt = combinedPersonalization?.updatedAt ?? null;
    if (!updatedAt || updatedAt === lastPersonalizationUpdateRef.current) {
      return;
    }
    lastPersonalizationUpdateRef.current = updatedAt;
    if (sampledLibraryPhotosRef.current.length === 0) {
      return;
    }
    const batch = buildSuggestionBatch(
      sampledLibraryPhotosRef.current,
      nextSuggestionBatchKey('personalized')
    );
    setSuggestionRailItems(previous => [...previous, ...batch]);
  }, [
    buildSuggestionBatch,
    combinedPersonalization?.updatedAt,
    nextSuggestionBatchKey,
    useWorkspaceTaskRailOnly,
  ]);

  const openOverlay = React.useCallback(
    async (
      mode: 'text' | 'voice',
      sessionId: string,
      options?: { message?: string; targetAgentId?: string }
    ): Promise<boolean> => {
      const trimmedMessage = typeof options?.message === 'string' ? options.message.trim() : '';
      const targetAgentId = options?.targetAgentId?.trim() || agentId;
      const targetAgentName =
        targetAgentId === MYRA_PERSONALIZATION_AGENT_ID ? 'Myra' : agentDisplayName;
      const electronAPI = (
        window as {
          electronAPI?: {
            avatarMode?: {
              enable: (
                agentId: string,
                sessionId: string | null,
                mode: 'text' | 'voice',
                options?: {
                  agentName?: string;
                  skipMinimize?: boolean;
                  skipIntroPhrase?: boolean;
                  summonMessage?: string;
                }
              ) => Promise<{ success: boolean; error?: string }>;
            };
          };
        }
      ).electronAPI;

      if (!electronAPI?.avatarMode?.enable) {
        showError('Windowed chat mode is unavailable.');
        return false;
      }

      const result = await electronAPI.avatarMode.enable(targetAgentId, sessionId, mode, {
        agentName: targetAgentName,
        skipMinimize: true,
        skipIntroPhrase: mode === 'text' && trimmedMessage.length > 0,
        summonMessage: mode === 'text' && trimmedMessage.length > 0 ? trimmedMessage : undefined,
      });

      if (!result?.success) {
        console.warn('[NewChatPage] Failed to open overlay:', result?.error);
        showError(`Failed to open ${mode === 'voice' ? 'voice' : 'chat'} session.`);
        return false;
      }

      return true;
    },
    [agentDisplayName, agentId]
  );

  const handleExamplePhraseClick = React.useCallback(
    async (selection: {
      message: string;
      photo?: SampledLibraryPhoto;
      enableAutopilot?: boolean;
      targetAgentId?: string;
      provider?: 'codex' | 'claude' | 'gemini';
    }) => {
      try {
        const trimmedPhrase = selection.message.trim();
        const targetAgentId = selection.targetAgentId?.trim() || agentId;
        const shouldEnableAutopilot = selection.enableAutopilot === true;
        const providerOverride = selection.provider;
        if (!trimmedPhrase) {
          return;
        }

        const preparedPhotoAttachment = selection.photo
          ? await buildSampledPhotoAttachment(selection.photo)
          : null;

        if (!canUseWindowedOverlay) {
          setLaunchingText(true);
          try {
            const launchSessionId =
              targetAgentId === agentId
                ? await createSession({
                    ...(shouldEnableAutopilot ? { autoApproveTools: true } : {}),
                    ...(providerOverride ? { provider: providerOverride } : {}),
                  })
                : await createSessionForAgent(targetAgentId, {
                    ...(shouldEnableAutopilot ? { autoApproveTools: true } : {}),
                    ...(providerOverride ? { provider: providerOverride } : {}),
                  });
            const launchAgentId = getCreatedSessionAgentId(launchSessionId, targetAgentId);
            markOptimisticRemoteSessionActive(
              launchSessionId,
              launchAgentId ?? targetAgentId,
              launchAgentId === agentId ? agentDisplayName : null
            );
            await queuePendingRemoteNewChatLaunch({
              sessionId: launchSessionId,
              agentId: launchAgentId ?? targetAgentId,
              workspaceId:
                effectiveRemoteWorkspaceTaskScopeId ||
                (!isDefaultSelectedWorkspace ? selectedWorkspace.id : null),
              message: trimmedPhrase,
              attachments: preparedPhotoAttachment ? [preparedPhotoAttachment.payload] : undefined,
            });
            setDraft('');
            setQueuedMessages([]);
            setDraftSessionId(null);
            openLaunchedTextChat(launchSessionId, launchAgentId ?? targetAgentId);
          } catch (error) {
            console.error('[NewChatPage] Failed to launch scoped remote phrase:', error);
            showError('Failed to start a new chat session.');
          } finally {
            setLaunchingText(false);
          }
          return;
        }

        const sessionId =
          targetAgentId === agentId
            ? shouldEnableAutopilot || Boolean(providerOverride)
              ? await createSession({
                  ...(shouldEnableAutopilot ? { autoApproveTools: true } : {}),
                  ...(providerOverride ? { provider: providerOverride } : {}),
                })
              : await ensureDraftSession()
            : await createSessionForAgent(targetAgentId, {
                ...(shouldEnableAutopilot ? { autoApproveTools: true } : {}),
                ...(providerOverride ? { provider: providerOverride } : {}),
              });
        if (!sessionId) {
          return;
        }

        setLaunchingText(true);
        try {
          const launchAgentId = getCreatedSessionAgentId(sessionId, targetAgentId) ?? targetAgentId;
          markOptimisticRemoteSessionActive(
            sessionId,
            launchAgentId,
            launchAgentId === agentId ? agentDisplayName : null
          );
          if (preparedPhotoAttachment) {
            useAttachmentStore
              .getState()
              .setPendingAttachment(sessionId, preparedPhotoAttachment.pending);
          }
          const opened = await openOverlay('text', sessionId, {
            message: trimmedPhrase,
            targetAgentId,
          });
          if (!opened) {
            return;
          }
          setDraft('');
          setQueuedMessages([]);
          setDraftSessionId(null);
        } finally {
          setLaunchingText(false);
        }
        return;
      } catch (error) {
        console.error('[NewChatPage] Failed to prepare example phrase attachment:', error);
        showError('Failed to prepare the photo attachment.');
      }
    },
    [
      agentDisplayName,
      agentId,
      buildSampledPhotoAttachment,
      canUseWindowedOverlay,
      createSession,
      createSessionForAgent,
      effectiveRemoteWorkspaceTaskScopeId,
      ensureDraftSession,
      getCreatedSessionAgentId,
      isDefaultSelectedWorkspace,
      openLaunchedTextChat,
      openOverlay,
      queuePendingRemoteNewChatLaunch,
      selectedWorkspace.id,
      showError,
    ]
  );

  React.useEffect(() => {
    handleExamplePhraseClickRef.current = selection => {
      void handleExamplePhraseClick(selection);
    };
  }, [handleExamplePhraseClick]);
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
        canUseWindowedOverlay,
        agentId,
        draftSessionId,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
        workspaceId:
          effectiveRemoteWorkspaceTaskScopeId ||
          (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined),
      });
      console.log('[NewChatPage] handleSubmit:start', {
        hasLaunchContent,
        draftLength: effectiveDraft.trim().length,
        attachmentCount: pendingAttachments.length,
        queuedMessageCount: queuedMessages.length,
        canUseWindowedOverlay,
        agentId,
        draftSessionId,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
        workspaceId:
          effectiveRemoteWorkspaceTaskScopeId ||
          (!isDefaultSelectedWorkspace ? selectedWorkspace.id : undefined),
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

      if (!canUseWindowedOverlay) {
        setLaunchingText(true);
        try {
          const trimmedDraft = effectiveDraft.trim();
          const initialAttachments =
            pendingAttachments.length > 0
              ? await Promise.all(pendingAttachments.map(buildAttachmentPayloadFromPending))
              : undefined;
          console.log('[NewChatPage] handleSubmit:createSession', {
            draftLength: trimmedDraft.length,
            attachmentCount: initialAttachments?.length ?? 0,
            queuedMessageCount: queuedMessages.length,
          });
          const resolvedSessionId = draftSessionId || (await createSession());
          const launchAgentId =
            getCreatedSessionAgentId(
              resolvedSessionId,
              workspaceLaunchAgentId || sessionLaunchAgentId || primaryAssistantId
            ) ||
            workspaceLaunchAgentId ||
            sessionLaunchAgentId ||
            primaryAssistantId;
          if (!launchAgentId || (!isDefaultSelectedWorkspace && launchAgentId === ROOT_AGENT_ID)) {
            throw new Error('The workspace assistant is still loading. Please try again.');
          }
          console.log('[NewChatPage] handleSubmit:createSession:done', {
            resolvedSessionId,
            launchAgentId,
          });
          markOptimisticRemoteSessionActive(resolvedSessionId, launchAgentId, agentDisplayName);
          if (trimmedDraft.length > 0 || (initialAttachments?.length ?? 0) > 0) {
            await queuePendingRemoteNewChatLaunch({
              sessionId: resolvedSessionId,
              agentId: launchAgentId,
              workspaceId:
                effectiveRemoteWorkspaceTaskScopeId ||
                (!isDefaultSelectedWorkspace ? selectedWorkspace.id : null),
              message: trimmedDraft,
              attachments: initialAttachments,
            });
          }
          useAttachmentStore.getState().clearPendingAttachment(attachmentSessionId);
          setQueuedMessages([]);
          setDraftSessionId(null);
          console.log('[NewChatPage] handleSubmit:navigate', {
            sessionId: resolvedSessionId,
            mode: 'text',
            hasPendingInitialSend: trimmedDraft.length > 0 || (initialAttachments?.length ?? 0) > 0,
          });
          openLaunchedTextChat(resolvedSessionId, launchAgentId);
        } catch (error) {
          restoreSubmittedDraft();
          console.error('[NewChatPage] Failed to launch scoped remote chat:', {
            agentId: sessionLaunchAgentId,
            draftLength: effectiveDraft.trim().length,
            attachmentCount: pendingAttachments.length,
            queuedMessageCount: queuedMessages.length,
            canUseWindowedOverlay,
            chatContext: runtimeAPI.getContext(),
            remoteScoped: isRemoteScopedLocation(),
            error: toErrorLog(error),
          });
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
        }
        return;
      }

      const sessionId = await ensureDraftSession();
      if (!sessionId) {
        restoreSubmittedDraft();
        return;
      }

      setLaunchingText(true);
      try {
        const launchAgentId =
          getCreatedSessionAgentId(
            sessionId,
            workspaceLaunchAgentId || sessionLaunchAgentId || primaryAssistantId
          ) ||
          workspaceLaunchAgentId ||
          sessionLaunchAgentId ||
          primaryAssistantId;
        if (!launchAgentId || (!isDefaultSelectedWorkspace && launchAgentId === ROOT_AGENT_ID)) {
          throw new Error('The workspace assistant is still loading. Please try again.');
        }
        markOptimisticRemoteSessionActive(sessionId, launchAgentId, agentDisplayName);
        console.log('[NewChatPage] handleSubmit:openOverlay:start', {
          sessionId,
          draftLength: effectiveDraft.trim().length,
        });
        const opened = await openOverlay('text', sessionId, { message: effectiveDraft });
        console.log('[NewChatPage] handleSubmit:openOverlay:result', {
          sessionId,
          opened,
        });
        if (!opened) {
          restoreSubmittedDraft();
          return;
        }
        useAttachmentStore.getState().clearPendingAttachment(sessionId);
        if (attachmentSessionId !== sessionId) {
          useAttachmentStore.getState().clearPendingAttachment(attachmentSessionId);
        }
        setQueuedMessages([]);
        setDraftSessionId(null);
      } catch (error) {
        restoreSubmittedDraft();
        throw error;
      } finally {
        setLaunchingText(false);
      }
    },
    [
      agentDisplayName,
      isDefaultSelectedWorkspace,
      canUseWindowedOverlay,
      sessionLaunchAgentId,
      workspaceLaunchAgentId,
      draft,
      buildAttachmentPayloadFromPending,
      createSession,
      ensureDraftSession,
      getCreatedSessionAgentId,
      agentId,
      openLaunchedTextChat,
      openOverlay,
      attachmentSessionId,
      pendingAttachments,
      primaryAssistantId,
      queuePendingRemoteNewChatLaunch,
      queuedMessages.length,
      effectiveRemoteWorkspaceTaskScopeId,
      selectedWorkspace.id,
      showError,
    ]
  );

  const handleStartVoice = React.useCallback(async () => {
    if (!canUseWindowedOverlay) {
      setLaunchingVoice(true);
      try {
        const voiceSessionId = await createSession();
        const voiceAgentId =
          getCreatedSessionAgentId(voiceSessionId, sessionLaunchAgentId || agentId) || agentId;
        markOptimisticRemoteSessionActive(voiceSessionId, voiceAgentId, agentDisplayName);
        openChatViewForSession(voiceSessionId, { mode: 'voice' });
      } catch (error) {
        console.error('[NewChatPage] Failed to launch scoped remote voice session:', error);
        showError('Failed to start a new voice session.');
      } finally {
        setLaunchingVoice(false);
      }
      return;
    }

    setLaunchingVoice(true);
    try {
      const voiceSessionId = await createSession();
      if (!voiceSessionId) {
        return;
      }
      const voiceAgentId =
        getCreatedSessionAgentId(voiceSessionId, sessionLaunchAgentId || agentId) || agentId;
      markOptimisticRemoteSessionActive(voiceSessionId, voiceAgentId, agentDisplayName);
      setInlineVoiceSession({
        sessionId: voiceSessionId,
        agentId: voiceAgentId,
      });
    } catch (error) {
      console.error('[NewChatPage] Failed to launch voice session:', error);
      showError('Failed to start a new voice session.');
    } finally {
      setLaunchingVoice(false);
    }
  }, [
    agentId,
    agentDisplayName,
    canUseWindowedOverlay,
    createSession,
    getCreatedSessionAgentId,
    sessionLaunchAgentId,
    showError,
  ]);

  const handleOpenSketch = React.useCallback(async () => {
    const sessionId = await ensureDraftSession();
    if (!sessionId) {
      return;
    }

    const canvasId = createSketchCanvasId();
    const streamId = canvasId;
    const now = Date.now();
    const displayCanvasSuffix = canvasId.slice(-8);

    useLiveStreamStore.getState().updateStream(sessionId, {
      streamId,
      appId: SKETCH_APP_ID,
      appName: SKETCH_APP_NAME,
      windowId: streamId,
      windowName: `${SKETCH_WINDOW_NAME} (${displayCanvasSuffix})`,
      sessionId,
      agentId: 'local',
      timestamp: now,
      createdAt: now,
      updatedAt: now,
      status: 'running',
      frames: [],
      annotations: [],
    });

    setFocusedLiveStreamId(streamId);
    setSelectedLiveStream({ sessionId, streamId });
  }, [ensureDraftSession, setSelectedLiveStream]);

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
            agentId,
            sessionId,
            source: 'user',
            hiddenFromConversation: true,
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
    [activeRouteSessionId, agentId, ensureDraftSession, refreshQueuedMessages, showError]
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
            cancelledType: 'other',
            cancelledReason: 'Cancelled by user',
          },
          'User cancelled todo item',
          {
            agentId,
            sessionId,
            source: 'user',
            hiddenFromConversation: true,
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
    [agentId, refreshQueuedMessages, showError, todoSessionId]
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
    if (!configured || !streamOnlySessionId || !agentId) return null;
    return buildConfiguredStreamPlaceholder(configured, streamOnlySessionId, agentId, {
      status: desktopStreamStartState === 'error' ? 'error' : 'running',
    });
  }, [
    stableEmbeddedLiveStream,
    configuredDesktopStream,
    initialDesktopPlaceholderStream,
    streamOnlySessionId,
    agentId,
    desktopStreamStartState,
  ]);
  const canSend = draft.trim().length > 0 || pendingAttachments.length > 0;
  const activeChatSessionId = concreteRouteSessionId;
  const activeChatAgentId = activeChatSessionId
    ? (activeChatSessionId === activeRouteSessionId
        ? normalizeSessionAgentId(activeConversationAgentId)
        : null) ||
      getCreatedSessionAgentId(activeChatSessionId, null) ||
      ''
    : agentId;
  const desktopMetadataSessionId =
    activeChatSessionId ?? (shouldUseCompactStreamStage ? compactDesktopStream?.sessionId : null);
  const chatDesktopParticipants = useAssignedStreamDevices({
    enabled: Boolean(desktopMetadataSessionId && activeChatAgentId),
    sessionId: desktopMetadataSessionId,
    agentId: activeChatAgentId,
    workspaceId: embeddedStreamWorkspaceId,
    deviceId: headerSelectorSelectedDeviceId,
  });
  const defaultCompactDesktopPreview =
    shouldUseCompactStreamStage && compactDesktopStream?.sessionId ? (
      <CollapsedStreamPreview
        sessionId={compactDesktopStream.sessionId}
        streamId={compactDesktopStream.streamId}
        stream={compactDesktopStream}
        workspaceId={embeddedStreamWorkspaceId}
        deviceId={headerSelectorSelectedDeviceId}
        previewImageSrc={
          chatDesktopParticipants.participants.find(
            participant => participant.deviceId === headerSelectorSelectedDeviceId
          )?.thumbnailUri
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

  const selectedDesktopParticipant =
    chatDesktopParticipants.participants.length > 1
      ? chatDesktopParticipants.selectedParticipant
      : null;
  const participantDesktopScope = JSON.stringify([
    activeChatSessionId,
    activeChatAgentId,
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
    setParticipantDesktopOpenScope(participantDesktopScope);
    setFocusedLiveStreamId(compactDesktopStream.streamId);
    if (isCompactStreamViewport) setFullscreenLiveStreamId(compactDesktopStream.streamId);
  }, [
    activeChatSessionId,
    participantDesktopScope,
    compactDesktopStream?.streamId,
    isCompactStreamViewport,
  ]);
  const participantDesktopOpen =
    participantDesktopOpenScope === participantDesktopScope &&
    Boolean(selectedDesktopParticipant && compactDesktopStream);
  const participantBaseStream = participantDesktopOpen
    ? compactDesktopStream
    : streamStagePrimaryStream;
  const showConversationTextOnly = Boolean(
    activeChatSessionId &&
    !participantDesktopOpen &&
    (shouldUseCompactStreamStage || !focusedLiveStreamId) &&
    !fullscreenLiveStreamId &&
    !isRemoteLaunchedDesktopView
  );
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
  const participantPrimaryStream = React.useMemo(() => {
    if (!selectedDesktopParticipant || !isDesktopLiveStream(participantBaseStream))
      return participantBaseStream;
    return {
      ...participantBaseStream!,
      agentId: selectedDesktopParticipant.agentId,
      sessionId: selectedDesktopParticipant.sessionId,
      appName: selectedDesktopParticipant.desktopLabel,
      windowName: selectedDesktopParticipant.desktopLabel,
      ...(selectedEmployeeDesktop ? { frames: [], displayBounds: undefined } : {}),
      desktopPlatform: selectedDesktopParticipant.platform,
    } as LiveStream;
  }, [selectedDesktopParticipant, selectedEmployeeDesktop, participantBaseStream]);
  const compactDesktopPreview =
    chatDesktopParticipants.participants.length > 1 ? (
      <div
        role="group"
        aria-label="Participant desktops"
        className="flex max-w-full gap-2 overflow-x-auto"
      >
        {chatDesktopParticipants.participants.map(participant => (
          <CollapsedStreamPreview
            key={participant.deviceId}
            sessionId={participant.sessionId}
            streamId={`participant-desktop:${participant.deviceId}`}
            workspaceId={embeddedStreamWorkspaceId}
            deviceId={participant.deviceId}
            displayName={participant.desktopLabel}
            previewImageSrc={participant.thumbnailUri}
            emphasized
            selected={selectedDesktopParticipant?.deviceId === participant.deviceId}
            allowLiveWebRtcPreview={false}
            onExpand={() => {
              const deviceId = participant.deviceId;
              chatDesktopParticipants.selectParticipant(deviceId);
              // A text-only chat may have no registered desktop event yet. Open the
              // existing desktop placeholder directly; the viewer starts the selected
              // device's real stream with its explicit session/device scope.
              setParticipantDesktopOpenScope(participantDesktopScope);
              if (compactDesktopStream) {
                setFocusedLiveStreamId(compactDesktopStream.streamId);
                if (isCompactStreamViewport)
                  setFullscreenLiveStreamId(compactDesktopStream.streamId);
              }
            }}
          />
        ))}
      </div>
    ) : (
      defaultCompactDesktopPreview
    );
  const rightChatPanelOpen = Boolean(activeChatSessionId);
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
      agentId: routeChatAgentId || agentId,
    });
    setCurrentView('new-chat');
  }, [
    activeRouteSessionId,
    agentId,
    liveStreams.length,
    pushRemoteRoute,
    routeChatAgentId,
    setCurrentView,
  ]);
  const handleOpenNewChatPage = React.useCallback(() => {
    if (activeChatSessionId) {
      if (activeChatAgentId && typeof window !== 'undefined' && isFloatingChatViewport(window)) {
        const conversationRecord =
          useSessionConversationStore.getState().conversations[activeChatSessionId];
        const taskId = resolveSessionTaskId(conversationRecord) || null;
        const title = resolveMiniChatTitle(
          conversationRecord?.title,
          conversationRecord?.sessionContext,
          { taskId }
        );
        openMiniChat({
          sessionId: activeChatSessionId,
          agentId: activeChatAgentId,
          title: title.title,
          hasExplicitTitle: title.hasExplicitTitle,
          participants: [{ id: activeChatAgentId, name: agentDisplayName }],
          taskId,
          workspaceId: effectiveRemoteWorkspaceTaskScopeId,
          deviceId: effectiveRemoteDeviceId,
          returnView: 'new-chat',
        });
      }
      closeActiveChatPanel();
    }
    if (shouldOpenNewChatAsMiniChat()) {
      if (newMiniChatPromiseRef.current) {
        return;
      }
      const promise = createSession({ focus: false })
        .then(nextSessionId => {
          const nextAgentId =
            createdSessionAgentIdsRef.current[nextSessionId] ||
            workspaceLaunchAgentId ||
            sessionLaunchAgentId ||
            agentId;
          openLaunchedTextChat(nextSessionId, nextAgentId);
        })
        .catch(error => {
          console.error('[NewChatPage] Failed to open empty mini chat:', error);
          showError('Failed to start a new mini chat.');
        })
        .finally(() => {
          newMiniChatPromiseRef.current = null;
        });
      newMiniChatPromiseRef.current = promise;
      return;
    }
    pushRemoteRoute({
      view: 'new-chat',
      sessionId: null,
      mode: 'text',
      agentId: routeChatAgentId || agentId,
    });
    setCurrentView('new-chat');
  }, [
    activeChatAgentId,
    activeChatSessionId,
    agentId,
    agentDisplayName,
    closeActiveChatPanel,
    createSession,
    effectiveRemoteDeviceId,
    effectiveRemoteWorkspaceTaskScopeId,
    openLaunchedTextChat,
    openMiniChat,
    pushRemoteRoute,
    routeChatAgentId,
    sessionLaunchAgentId,
    setCurrentView,
    shouldOpenNewChatAsMiniChat,
    showError,
    workspaceLaunchAgentId,
  ]);
  const handleOpenTasksPage = React.useCallback(() => {
    setChatsDrawerOpen(false);
    if (activeRouteSessionId && liveStreams.length > 0) {
      setPreservedStreamSessionId(activeRouteSessionId);
    }
    pushRemoteRoute({
      view: 'tasks',
      sessionId: null,
      mode: 'text',
      agentId: taskReturnScope?.agentId || routeChatAgentId || agentId,
      ...(taskReturnScope
        ? {
            deviceId: taskReturnScope.deviceId,
            workspaceId: taskReturnScope.workspaceId,
            sessionInitAgentId: taskReturnScope.agentId,
          }
        : {}),
    });
    setCurrentView('tasks');
  }, [
    activeRouteSessionId,
    agentId,
    liveStreams.length,
    pushRemoteRoute,
    routeChatAgentId,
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
    <RemoteWorkspaceDeviceSelector
      devices={headerSelectorDevices}
      selectedDeviceId={headerSelectorSelectedDeviceId}
      onRefreshDevices={onRefreshRemoteHeaderDevices ?? undefined}
      onSelectDevice={deviceId => {
        if (onSelectRemoteHeaderDevice) {
          navigateHeaderSelectorDevice(deviceId, null, { routeManagedByBootstrap: true });
          onSelectRemoteHeaderDevice(deviceId);
          return;
        }
        navigateHeaderSelectorDevice(deviceId);
      }}
      onDeleteDevice={deviceId => {
        void onDeleteRemoteHeaderDevice?.(deviceId);
      }}
      workspaces={headerSelectorWorkspaces}
      selectedWorkspaceId={headerSelectorSelectedWorkspaceId}
      onSelectDeviceWorkspace={(deviceId, workspaceId) => {
        if (onSelectRemoteHeaderDeviceWorkspace) {
          navigateHeaderSelectorDevice(deviceId, workspaceId, {
            routeManagedByBootstrap: true,
          });
          onSelectRemoteHeaderDeviceWorkspace(deviceId, workspaceId);
          setSelectedWorkspaceId(workspaceId, { selectionMode: 'auto' });
          return;
        }
        onSelectRemoteHeaderDevice?.(deviceId);
        onSelectRemoteHeaderWorkspace?.(workspaceId);
        setSelectedWorkspaceId(workspaceId, { selectionMode: 'auto' });
        navigateHeaderSelectorDevice(deviceId, workspaceId);
      }}
      onSelectWorkspace={workspaceId => {
        const nextWorkspace = headerSelectorWorkspaces.find(
          workspace => workspace.id === workspaceId
        );
        if (hasRoutedWorkspaceScope && nextWorkspace?.id && onSelectRemoteHeaderWorkspace) {
          setSelectedWorkspaceId(nextWorkspace.id, { selectionMode: 'auto' });
          onSelectRemoteHeaderWorkspace(nextWorkspace.id);
          return;
        }
        setSelectedWorkspaceId(workspaceId);
      }}
      onRefresh={refreshHeaderWorkspaces}
      refreshing={refreshingWorkspaces}
      flattenWorkspaces={true}
      workspaceDeviceLabels={workspaceDeviceLabels}
      workspaceDeviceDescriptions={workspaceDeviceDescriptions}
      workspaceDeviceEmails={workspaceDeviceEmails}
      devicePreviewSrcs={devicePreviewSrcs}
      deferOpenUntilOptionsReady={headerSelectorOptionsPending}
      onOpenAgentSettings={target => {
        const targetName = target.agentName.trim().toLowerCase();
        const matchingAgent = agents.find(candidate => {
          const candidateId = normalizePrimaryAssistantAgentId(candidate.id);
          return (
            candidateId === normalizePrimaryAssistantAgentId(target.agentId) ||
            candidate.name?.trim().toLowerCase() === targetName
          );
        });
        const workspaceAgentId =
          normalizePrimaryAssistantAgentId(matchingAgent?.id ?? target.agentId) ?? ROOT_AGENT_ID;
        openAgentConfigForTarget({
          agentId: workspaceAgentId,
          agentName: target.agentName,
        });
      }}
    />
  );

  if (isRouteDeviceUnavailable) {
    return (
      <div
        className={`aglit-new-chat-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950 ${themeSurfaceClassName}`}
        style={{ WebkitAppRegion: 'no-drag', ...pageSurfaceStyle } as React.CSSProperties}
      >
        <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
        <div className="aglit-new-chat-main-shell relative z-20 flex h-full min-h-0 w-full flex-col px-2 pb-2 pt-2 sm:px-7 sm:pb-7 sm:pt-4">
          <RemoteWorkspaceHeader
            selector={remoteWorkspaceHeaderSelector}
            chatsOpen={chatsDrawerOpen}
            chatsPanel={
              <RecentConversationsPanel
                hideHeader={true}
                onConversationClick={summary => handleRecentConversationClick(summary)}
              />
            }
            tasksOpen={false}
            showChatToggle={true}
            todoCount={queuedPendingCount}
            chatMode={activeChatSessionId ? 'existing' : 'new'}
            onToggleChats={() => setChatsDrawerOpen(open => !open)}
            onToggleTasks={handleOpenTasksPage}
            tasksHref={tasksHref}
            brandHref={newChatHref}
            onBrandClick={handleOpenNewChatPage}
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
                  'The selected device could not be reached. Retry it or choose another device.'}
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
                <a
                  className="rounded-full border border-neutral-300 bg-white px-5 py-3 text-sm font-semibold text-neutral-900"
                  href="/"
                >
                  Choose another device
                </a>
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
        style={{ WebkitAppRegion: 'no-drag', ...pageSurfaceStyle } as React.CSSProperties}
      >
        <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
        <div className="aglit-new-chat-main-shell relative z-20 flex h-full min-h-0 w-full flex-col px-2 pb-2 pt-2 sm:px-7 sm:pb-7 sm:pt-4">
          <RemoteWorkspaceHeader
            selector={remoteWorkspaceHeaderSelector}
            chatsOpen={chatsDrawerOpen}
            chatsPanel={
              <RecentConversationsPanel
                hideHeader={true}
                onConversationClick={summary => handleRecentConversationClick(summary)}
              />
            }
            tasksOpen={false}
            showChatToggle={true}
            todoCount={queuedPendingCount}
            chatMode={activeChatSessionId ? 'existing' : 'new'}
            onToggleChats={() => setChatsDrawerOpen(open => !open)}
            onToggleTasks={handleOpenTasksPage}
            tasksHref={tasksHref}
            brandHref={newChatHref}
            onBrandClick={handleOpenNewChatPage}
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
                      agentId: primaryAssistantId,
                      sessionInitAgentId: primaryAssistantId,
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

  if (shouldShowWorkspaceLoading) {
    return (
      <div
        className={`aglit-new-chat-surface relative flex h-full min-h-full flex-col overflow-hidden text-neutral-950 ${themeSurfaceClassName} ${
          isRemoteLaunchedDesktopView ? 'is-remote-launched-desktop' : ''
        }`}
        style={
          {
            WebkitAppRegion: 'no-drag',
            ...pageSurfaceStyle,
          } as React.CSSProperties
        }
      >
        <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
        <div
          className={`aglit-new-chat-main-shell relative z-20 flex h-full min-h-0 w-full flex-col px-2 pb-2 pt-2 sm:px-7 sm:pb-7 sm:pt-4 ${
            isRemoteLaunchedDesktopView ? 'is-remote-launched-desktop' : ''
          }`}
        >
          {!isRemoteLaunchedDesktopView ? (
            <RemoteWorkspaceHeader
              selector={remoteWorkspaceHeaderSelector}
              chatsOpen={chatsDrawerOpen}
              chatsPanel={
                <RecentConversationsPanel
                  hideHeader={true}
                  onConversationClick={summary => handleRecentConversationClick(summary)}
                />
              }
              tasksOpen={false}
              showChatToggle={true}
              todoCount={queuedPendingCount}
              chatMode={activeChatSessionId ? 'existing' : 'new'}
              onToggleChats={() => {
                setChatsDrawerOpen(open => !open);
              }}
              onToggleTasks={handleOpenTasksPage}
              tasksHref={tasksHref}
              brandHref={newChatHref}
              onBrandClick={handleOpenNewChatPage}
              onNewChat={handleOpenNewChatPage}
              newChatHref={newChatHref}
            />
          ) : null}
          <div className="mx-auto flex w-full max-w-[760px] flex-1 flex-col px-1">
            <RemoteWorkspaceLoadingState />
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
      style={
        {
          WebkitAppRegion: 'no-drag',
          ...workspaceThemeStyle,
          ...pageSurfaceStyle,
        } as React.CSSProperties
      }
    >
      {personalizationEnabled &&
      !useWorkspaceTaskRailOnly &&
      !isRemoteScopedRoute &&
      !isRemoteLaunchedDesktopView ? (
        <HomePersonalizationPanel
          agentId={agentId}
          sessionId={draftSessionId}
          onPersonalizationChange={setHomePersonalization}
          personalization={combinedPersonalization}
        />
      ) : null}
      <div className="aglit-new-chat-grain pointer-events-none fixed inset-0" />
      <div
        className={`aglit-new-chat-main-shell relative z-20 flex h-full min-h-0 w-full flex-col ${
          fullscreenLiveStreamId
            ? 'p-0'
            : 'aglit-new-chat-main-shell-padded px-2 pt-2 sm:px-7 sm:pt-4'
        } ${isRemoteLaunchedDesktopView ? 'is-remote-launched-desktop' : ''}`}
      >
        {!isRemoteLaunchedDesktopView && !fullscreenLiveStreamId ? (
          <RemoteWorkspaceHeader
            selector={remoteWorkspaceHeaderSelector}
            chatsOpen={chatsDrawerOpen}
            chatsPanel={
              <RecentConversationsPanel
                hideHeader={true}
                onConversationClick={summary => handleRecentConversationClick(summary)}
              />
            }
            tasksOpen={false}
            showChatToggle={true}
            todoCount={queuedPendingCount}
            chatMode={activeChatSessionId ? 'existing' : 'new'}
            onToggleChats={() => {
              setChatsDrawerOpen(open => !open);
            }}
            onToggleTasks={handleOpenTasksPage}
            tasksHref={tasksHref}
            brandHref={newChatHref}
            onBrandClick={handleOpenNewChatPage}
            onNewChat={handleOpenNewChatPage}
            newChatHref={newChatHref}
          />
        ) : null}

        <main
          className={`relative min-h-0 flex-1 ${
            isRemoteLaunchedDesktopView || fullscreenLiveStreamId ? 'p-0' : 'pb-0 pt-3 sm:pt-4'
          }`}
        >
          {activeChatSessionId && shouldShowConcreteChatRuntimeLoading ? (
            <section
              style={{
                viewTransitionName: chatPresentationTransitionName(activeChatSessionId),
              }}
              className={`aglit-new-chat-conversation-surface relative h-full min-h-0 overflow-hidden rounded-[12px] border-0 bg-white sm:rounded-[20px] ${
                isRemoteLaunchedDesktopView ? 'aglit-new-chat-remote-desktop-panel' : ''
              }`}
            >
              <div className="flex h-full min-h-0" role="status" aria-live="polite">
                <RemoteWorkspaceLoadingState
                  title="Loading conversation"
                  subtitle="Connecting to the selected device"
                />
              </div>
            </section>
          ) : (
            <section
              data-aglit-mobile-stream-surface="true"
              className={`aglit-new-chat-desktop-frame relative flex h-full min-h-0 flex-col overflow-hidden rounded-[12px] border-0 bg-white sm:rounded-[20px] ${
                rightChatPanelOpen
                  ? `is-chat-open${showConversationTextOnly ? ' is-chat-only' : ''}`
                  : ''
              } ${
                fullscreenLiveStreamId ? 'is-stream-fullscreen' : ''
              } ${(hasPrimaryStreamStageSurface || participantPrimaryStream) && !showConversationTextOnly ? 'has-stream-surface has-mobile-stream' : ''} ${
                embeddedLiveStreamExpanded ? 'is-mobile-stream-expanded' : ''
              } ${isRemoteLaunchedDesktopView ? 'is-remote-launched-desktop' : ''}`}
              style={
                {
                  '--aglit-new-chat-panel-width': `${chatPanelWidth}px`,
                  viewTransitionName: activeChatSessionId
                    ? chatPresentationTransitionName(activeChatSessionId)
                    : undefined,
                } as React.CSSProperties
              }
            >
              <div
                ref={streamStageElementRef}
                className={`aglit-new-chat-stream-stage ${rightChatPanelOpen ? 'is-chat-open' : ''}`}
                data-stream-count={streamStageStreams.length}
              >
                {!activeChatSessionId && compactDesktopPreview ? (
                  <div className="flex gap-2 p-3" data-testid="new-chat-compact-stream-thumbnails">
                    {compactDesktopPreview}
                  </div>
                ) : null}
                <NewChatFocusedStreamStage
                  primaryStream={participantPrimaryStream}
                  agentId={focusedEmployeeDesktop?.agentId ?? agentId}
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
                  fullscreenLiveStreamId={fullscreenLiveStreamId}
                  workspaceId={embeddedStreamWorkspaceId}
                  deviceId={focusedEmployeeDesktop?.deviceId ?? headerSelectorSelectedDeviceId}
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
              </div>

              {!activeChatSessionId && !isRemoteLaunchedDesktopView && !fullscreenLiveStreamId ? (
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
                    <NewChatComposer
                      agentDisplayName={agentDisplayName}
                      placeholderText={composerPlaceholder}
                      attachmentSessionId={attachmentSessionId}
                      draft={draft}
                      onDraftChange={setDraft}
                      onSubmit={(draftOverride?: string) => {
                        void handleSubmit(draftOverride);
                      }}
                      onStartVoice={() => {
                        void handleStartVoice();
                      }}
                      onOpenSketch={() => {
                        void handleOpenSketch();
                      }}
                      launchingText={launchingText}
                      launchingVoice={launchingVoice}
                      initializingSession={initializingSession}
                      activeSessionLaunch={draftSessionRunActive}
                      canSend={canSend}
                      theme={theme}
                      autoFocus
                    />
                  </div>
                </div>
              ) : null}

              <aside
                className={`aglit-new-chat-drawer absolute inset-0 z-30 h-full w-full rounded-[12px] border-0 bg-white shadow-none transition-all duration-300 ease-out sm:rounded-[20px] ${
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
                  <RemoteChatPage
                    key={activeChatSessionId}
                    initialSurface="desktop"
                    publicStreamSessionIdOverride={
                      preservedStreamSessionId ??
                      latestDesktopStreamSessionId ??
                      streamOnlySessionId
                    }
                    embeddedPanel={true}
                    additionalStreamPreview={compactDesktopPreview}
                    chatParticipants={chatDesktopParticipants.participants.map(participant => ({
                      id: participant.agentId,
                      name: participant.displayName,
                      isActive: participant.isActive,
                    }))}
                    onEmbeddedClose={closeActiveChatPanel}
                  />
                ) : null}
              </aside>
            </section>
          )}
        </main>
      </div>
      {inlineVoiceSession ? (
        <div className="fixed inset-0 z-50 bg-slate-950">
          <ChatDialog
            isOpen={true}
            onClose={() => setInlineVoiceSession(null)}
            agentId={inlineVoiceSession.agentId}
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
          />
        </div>
      ) : null}

      <TodoListDialog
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
      />
    </div>
  );
});
