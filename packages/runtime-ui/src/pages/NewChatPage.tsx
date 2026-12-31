import { ChatDesktopFrame, NewChatWorkspace } from '../components/chat/new-chat/NewChatWorkspace';
import { bindChatTiming, finishChatTiming, startChatTiming } from '../utils/operationsTiming';
import { RemoteConnectionFailureDetails } from '../components/RemoteConnectionFailureDetails';
import { SecureImage } from '../components/shared/SecureMedia';
import { isSessionProofImagePath } from '../utils/sessionAssetPath';
import { p1_chatTools } from '../generated/tool-client';
import { EXPAND_DEVICE_DESKTOP_EVENT, readDeviceViewLaunchIntent, updateDeviceViewFullscreen } from '@/utils/deviceViewLaunchIntent';
import { classifyDesktopStreamStartFailure, desktopStreamStartFailureReason, type DesktopStreamStartFailure } from '@/utils/desktopStreamStartFailure';
import { reportLoadFailure, type FailureIds } from '@/utils/failureLog';
import { useAvatarMonitorPlacement } from '@/components/chat/avatar/AvatarRoom';
import { isHostDesktopStream } from '../components/chat/live-stream/hostDesktopStream';
import { EmployeeStreamThumbnail, resolveEmployeeDesktopPreview } from '../components/aglit/EmployeeStreamThumbnail';
import { useCodexVoiceAvailability } from '../hooks/useCodexVoiceAvailability';
import { isMobileNativeRuntimeView, isPrivateNativeRuntimeView, mobileNativeRuntimeBridge, mobileNativeRuntimeDeviceId, mobileNativeRuntimeEmployeeId, mobileNativeRuntimeVoiceAvailable } from '../api/private-native-runtime';
import { reportDevVoice } from '../utils/devVoiceDiagnostics';
import { getMobileVoiceLaunchScope, rememberMobileVoiceLaunch } from '../utils/mobileVoiceLaunch';
import { resolvedRemoteAssistantId } from '../utils/remoteAssistantReadiness';
import { StreamAuditDialog } from '@/components/chat/dialog/StreamAuditDialog';
import { desktopStreamForTarget } from '../components/chat/live-stream/hostDesktopStream';
import { openStreamAuditTarget } from '@/components/chat/multi-chat/streamAuditNavigation';
import { isNativeRemoteSessionContext } from '@aglit-ai/public-api-client/browser-native-bootstrap';
import { getMobileComputersBridge } from '../../../host-setup-shared/src/contracts/mobile-computers';
import type { RemoteHeaderDeviceOption } from '@/components/aglit/RemoteDeviceSelector';
import { RemoteEmployeeSelector } from '@/components/aglit/RemoteEmployeeSelector';
import { EmployeePageHeader } from '@/components/aglit/EmployeePageHeader';
import { EmployeeLoadingState } from '@/components/aglit/EmployeeLoadingState';
import { useMobileChatViewport } from '@/components/chat/shared/useMobileChatViewport';
import { normalizePrimaryAssistantEmployeeId } from '../utils/employee-identity';
import { ROOT_EMPLOYEE_ID } from '@/components/chat/dialog/types';
import { compareStreamThumbnailOrder } from '@/components/chat/dialog/useLiveStreamUIHelpers';
import { useLiveStreams } from '@/components/chat/dialog/useLiveStreams';
import { CollapsedStreamPreview, PagePreviewCard } from '@/components/chat/live-stream/CollapsedStreamPreview';
import { PageStreamSurface } from '@/components/chat/live-stream/PageStream';
import { LiveStreamWindow } from '@/components/chat/live-stream/LiveStreamWindow';
import { StreamToolbarContext } from '@/components/chat/live-stream/useViewerBarSpace';
import { AssignedDeviceSelectorHostContext } from '@/components/chat/live-stream/AssignedDeviceSelectorHostContext';
import { ComposerDeviceSelector } from '@/components/chat/live-stream/ComposerDeviceSelector';
import { CompactChatHeader } from '../components/chat/multi-chat/CompactChatHeader';
import { expandMiniChat } from '../components/chat/multi-chat/miniChatNavigation';
import { ChatModelPicker, type ChatModelPickerProps } from '../components/chat/shared/ChatModelPicker';
import { useNewChatAction } from '../components/chat/new-chat/WindowedChatButton';
import { workspacePrompts } from '@/components/chat/new-chat/workspacePrompts';
import { WorkspaceTabs, type Display } from '@/components/chat/new-chat/WorkspaceTabs';
import { getDeviceEmployeeEmployeeId, toEmployeeNameFromDevice } from '@/components/aglit/RemoteEmployeeSelector.model';
import { isVisibleRegisteredProject } from '@/components/chat/new-chat/projectDirectory';
import { useDesktopSourceDevice } from '@/components/chat/live-stream/useDesktopSourceDevice';
import { isLocalDesktop } from '@/components/chat/live-stream/desktopVideoDemand';
import { ChatSurfaceVisibleContext, VmDisplayVisibilityContext } from '@/components/chat/live-stream/VmDisplayVisibilityContext';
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
import { MYRA_PERSONALIZATION_EMPLOYEE_ID } from '@/personalization/personalization-tasks';
import { useAgentConfigStore } from '@/stores/agentConfigStore';
import { resolveTaskChatReturn, useTaskChatReturnStore } from '@/stores/taskChatReturnStore';
import {
  buildRemoteEmployeeSelectionScopeKey,
  persistRemoteEmployeeSelection,
  readRemoteEmployeeSelection,
  resolveRemoteEmployeeSelection,
} from '@/utils/remoteEmployeeSelection';

import React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { resolveChatSendText } from '../components/chat/dialog/chatInputSessionActivity';
import { handoffNewChatAttachments } from '../utils/handoffNewChatAttachments';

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
  REMOTE_ROUTE_PATTERNS,
  normalizeExamplePhraseList,
} from '@aglit-ai/types';
import { AlertTriangle, FolderGit2, ListTodo, Loader2, Monitor, RefreshCw, X } from 'lucide-react';
import { CHAT_COMPANION_PAGE_LABELS, useChatCompanionPageStore } from '@/stores/chatCompanionPageStore';

import { NativeRuntimeAgentContext } from '../components/setup/CustomerHostAgentContext';
import { runtimeAPI } from '../api/runtime-api';
import { retryTransientModuleLoad } from '../config/stale-chunk-recovery';
import { deriveQueuedTodoPendingCount } from '../components/chat/dialog/todoPendingCount';
import { chatPresentationTransitionName } from '../components/chat/multi-chat/chatPresentationTransition';
import { selectMiniChatDesktop } from '../components/chat/multi-chat/miniChatNavigation';
import {
  getRegisteredDeviceStreamId,
  openRegisteredDeviceStream,
  returnFromRegisteredDeviceStream,
} from '../components/chat/live-stream/registeredDeviceStreamNavigation';
import { remoteChatSessionApi, type ChatDialogProps } from '../components/chat/dialog/types';
import { NewChatComposer } from '../components/chat/new-chat/NewChatComposer';
import type { RuntimeApi } from '@aglit-ai/types';
import { MovableNewChatGroup } from '../components/chat/new-chat/MovableNewChatGroup';
import { NewChatProjectCard } from '../components/chat/new-chat/NewChatProjectCard';
import type { StartReviewChat } from '../components/chat/new-chat/ReviewChatProgress';
import { ASK_ONCALL_TITLE } from '../components/chat/new-chat/AskOncallButton';
import { seedChatComposerDraft } from '../components/chat/dialog/useChatDialogViewState';
import { useNewChatProjectDirectory } from '../components/chat/new-chat/useNewChatProjectDirectory';
import { ProjectSurfacePane, embeddableSurface, useStreamPaneView } from '../components/chat/dialog/ProjectSurfacePane';
import { readNativeLocalDeviceId } from '../hooks/useNativeLocalDeviceId';
import {
  buildSubmissionPreviewAttachments,
  revokeSubmissionPreviewAttachments,
  type SubmissionPreview,
  useNewChatSubmissionPreview,
  useNewChatSubmissionHandoff,
} from '../components/chat/new-chat/useNewChatSubmission';
import {
  PENDING_NEW_CHAT_SESSION_KEY,
  normalizeTodos,
} from '../components/chat/new-chat/newChatUtils';
import { applyConfirmedTodoCancellation, cancelSessionTodo } from '../components/chat/dialog/useChatTodo';
import { isFloatingChatViewport, isMobileLayoutViewport } from '../constants/responsiveLayout';
import { useNativeWorkspaceEmployees } from '../hooks/useNativeWorkspaceEmployees';
import {
  p1_livestreamTools,

  p1_todoTools,
} from '../generated/tool-client';
import { getPublicAppOrigin } from '../config/service-endpoints';
import { isRemoteClientUpdateRequired } from '../utils/remoteClientCompatibility';
import { useRemoteEmployeeSelection } from '../hooks/useRemoteEmployeeSelection';
import { useToast } from '../hooks/useToast';
import { useAgentStore } from '../stores/agentStore';
import {
  normalizePendingAttachments,
  useAttachmentStore,
  useAttachmentStorageKey,
  attachmentStorageKey as buildAttachmentStorageKey,
} from '../stores/attachmentStore';
import { useFocusedLiveStreamStore } from '../stores/focusedLiveStreamStore';
import { useLiveStreamStore, type LiveStreamState } from '../stores/liveStreamStore';
import { usePageStore } from '../stores/pageStore';
import { useProviderSettingsStore } from '../stores/providerSettingsStore';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import {
  isRemoteNewChatLaunchStopped,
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
import { buildAttachmentPayloadFromPending, queuePendingRemoteNewChatLaunch } from '../utils/queueNewChatLaunch';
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
  markOptimisticRemoteSessionActive,
} from '../utils/sessionStreaming';
import {
  isSelectedStreamExpanded,
  shouldShowConversationTextOnly,
  shouldUseCompactStreamThumbnails,
} from './newChatCompactStreamViewport';

const LazyRecentConversations = React.lazy(() =>
  retryTransientModuleLoad(() => import('../components/RecentConversationsPanel'))
    .then(module => ({ default: module.RecentConversationsPanel }))
);

// The header clones the panel to pass its search and layout props.
function RecentConversationsPanel(props: React.ComponentProps<typeof LazyRecentConversations>) {
  return <React.Suspense fallback={<div role="status" className="p-4 text-sm">Loading recent chats…</div>}>
    <LazyRecentConversations {...props} />
  </React.Suspense>;
}

const RemoteStreamVerification = React.lazy(() => import('./RemoteTwoFactorPage').then(module => ({ default: module.RemoteTwoFactorPage })));

const loadChatDialog = () => import('../components/chat/dialog/ChatDialog').then(module => ({ default: module.ChatDialog }));
const ChatDialog = React.lazy(loadChatDialog);
const loadRemoteChatPage = () => import('../pages/RemoteChatPage').then(module => ({ default: module.RemoteChatPage }));
const RemoteChatPage = React.lazy(loadRemoteChatPage);
const ProjectSyncDialog = React.lazy(() => import('../components/chat/new-chat/ProjectSyncDialog').then(module => ({ default: module.ProjectSyncDialog })));
const loadSubmissionPreview = () => import('../components/chat/new-chat/NewChatSubmissionPreview').then(module => ({ default: module.NewChatSubmissionPreview }));
const LazySubmissionPreview = React.lazy(loadSubmissionPreview);

function NewChatSubmissionPreview(props: React.ComponentProps<typeof LazySubmissionPreview>) {
  return (
    <React.Suspense fallback={<EmployeeLoadingState />}>
      <LazySubmissionPreview {...props} />
    </React.Suspense>
  );
}

const TodoListDialog = React.lazy(() => import('../components/chat/shared/TodoListDialog').then(module => ({ default: module.TodoListDialog })));

const hasLiveStreamEntries = (streams: Record<string, LiveStream> | null | undefined): boolean =>
  Boolean(streams && Object.keys(streams).length > 0);

function openNativeMobileDesktop(stream: LiveStream | null | undefined): boolean {
  const deviceId = mobileNativeRuntimeDeviceId();
  const employeeId = mobileNativeRuntimeEmployeeId();
  if (!stream || !deviceId || !employeeId || stream.employeeId !== employeeId ||
      getRegisteredDeviceStreamId(stream) || readDeviceViewLaunchIntent({ employeeId, deviceId }).registeredDeviceId) return false;
  const nativeBrowser = stream.type === 'browser' && stream.appId === 'app.aglit.mobile-browser' &&
    stream.streamId === 'mobile-browser' && stream.windowId === 'mobile-browser' &&
    stream.captureTransport === 'native-screenshot-frames';
  const bridge = stream.type === 'desktop' || nativeBrowser ? mobileNativeRuntimeBridge() : null;
  if (!bridge?.openComputer) return false;
  // Defer one microtask so mount-time launch effects cannot precede the
  // retained chat's presentation listener.
  queueMicrotask(() => {
    window.dispatchEvent(new CustomEvent('aglit:native-desktop-return-to-chat'));
    void bridge.openComputer!().catch(error => console.warn('[NewChatPage] Failed to open native computer:', error));
  });
  return true;
}

// Native switches the remote account session inside the same WebView. Carry the
// clicked tab across the route handoff, never into a fresh visit or another account.
let pendingNativeTab: {
  account: string; host: string; device?: { deviceId: string; displayName: string }; expiresAt: number;
} | undefined;

const NEW_CHAT_LIVE_STREAM_HYDRATION_TAIL = 8;
const DESKTOP_AUTOSTART_LEASE_TTL_MS = 30_000;
const DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000] as const;
const MOBILE_COMPOSER_DRAFT_STORAGE_PREFIX = 'aglit.mobile.composer-draft.v2';
const NEW_CHAT_DRAFT_STORAGE_PREFIX = 'aglit.new-chat-draft.v1';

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

const newChatDraftStorage = (): Storage =>
  detectMobileEmbed() ? window.localStorage : window.sessionStorage;

const readNewChatDraft = (storageKey: string | null, legacyKey: string | null): string | null => {
  if (typeof window === 'undefined' || !storageKey) {
    return null;
  }
  try {
    return newChatDraftStorage().getItem(storageKey) ??
      (legacyKey ? window.localStorage.getItem(legacyKey) : null);
  } catch {
    return null;
  }
};

const persistNewChatDraft = (storageKey: string | null, draft: string): void => {
  if (typeof window === 'undefined' || !storageKey) {
    return;
  }
  try {
    newChatDraftStorage().setItem(storageKey, draft);
  } catch {
    // Draft persistence is best effort; the composer remains usable without storage.
  }
};

const getDesktopAutostartFailureRetryDelay = (failureCount: number): number =>
  DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS[
    Math.min(Math.max(0, failureCount - 1), DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS.length - 1)
  ];

const resolveChatSessionId = (storedSessionId: string | null): string | null => {
  if (typeof window === 'undefined') return storedSessionId;
  const { pathname, search } = window.location;
  const route = matchRemoteRoute(pathname, search);
  // On /chats the query owns the selection, including an absent sessionId.
  // The store can still describe the previous employee during navigation.
  if (route.routeId === 'employeeChat') return route.sessionId?.trim() || null;
  if (storedSessionId) return storedSessionId;
  const encodedSessionId = /^\/chats\/([^/]+)\/?$/.exec(pathname)?.[1];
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

const DESKTOP_AUTOSTART_LEASE_PREFIX = 'aglit:new-chat:desktop-autostart:';

const getDesktopAutostartLeaseKey = ({
  deviceId,
}: {
  employeeId?: string;
  deviceId: string;
}): string =>
  // Capture is a physical device/display resource. Agent, workspace, and chat
  // identifiers authorize a request; they must not create distinct publishers
  // or cross-tab start leases for the same screen.
  `${DESKTOP_AUTOSTART_LEASE_PREFIX}${deviceId || 'device'}:display-1`;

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

type DesktopPendingStream = { id: string; displayName: string; type: 'desktop'; alias: string; layout: 'focused' };

const getConfiguredStreamLabel = (stream: DesktopPendingStream): string =>
  stream.displayName.trim() || stream.id;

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

const buildDesktopPlaceholder = (
  surface: DesktopPendingStream, sessionId: string, employeeId: string,
  overrides: Partial<LiveStream> = {}
): LiveStream => {
  // Use the same primary display for the video lease and the input target.
  const desktop = desktopStreamForTarget({ sessionId, employeeId });
  return {
    ...desktop, displayName: surface.displayName, alias: 'desktop', appIcon: null,
    createdAt: desktop.timestamp, updatedAt: desktop.timestamp, ...overrides,
  };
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
      : isMobileLayoutViewport(window)
  );

  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const update = () => {
      // Unfolding a phone must keep the mobile chat and desktop-only controls.
      setIsCompact(isMobileLayoutViewport(window));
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
  primaryConfiguredStream: DesktopPendingStream | null;
  primaryLaunchState?: 'starting' | 'reconnecting' | 'error' | null;
  primaryLaunchMessage?: string | null;
  chatOpen: boolean;
  attachmentSessionId: string | null;
  attachmentStorageKey?: string;
  fullscreenLiveStreamId: string | null;
  deviceId?: string | null;
  employeeName?: string | null;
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
      !isTerminalLikeLiveStream(primaryStream) &&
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
  const mobileNewChatDesktopPreview = !chatOpen && !fullscreenLiveStreamId &&
    detectMobileEmbed() && isDesktopLiveStream(interactivePrimaryStream);
  const primaryLabel = primaryConfiguredStream
    ? getConfiguredStreamLabel(primaryConfiguredStream)
    : 'Desktop';
  const isFailure = primaryLaunchState === 'error';
  // One small card in one place: "Connecting...", "Reconnecting…" while recovery is still
  // trying, and a single plain line with Retry only once the computer is known to be
  // offline or recovery has given up. Ids and raw reasons go to the console failure log.
  const primaryStateText = isFailure
    ? primaryLaunchMessage?.trim() || "Can't reach this computer"
    : primaryLaunchState === 'reconnecting' ? 'Reconnecting…' : 'Connecting...';
  return (
    <div className="aglit-new-chat-stream-focused-layout">
      {interactivePrimaryStream ? (
        <div className="aglit-new-chat-stream-primary">
          <LiveStreamWindow
            key={interactivePrimaryStream.registeredDeviceId ?? 'host'}
            event={interactivePrimaryStream}
            attachmentSessionId={attachmentSessionId ?? undefined}
            attachmentStorageKey={attachmentStorageKey}
            signalingSessionId={normalizedStreamControlSessionId ?? undefined}
            deferWebRtc={connectionPending || !normalizedStreamControlSessionId}
            variant="full"
            showControls={!connectionPending && !avatarMonitorActive && !mobileNewChatDesktopPreview}
            showFooter={!avatarMonitorActive}
            showDeviceSelector={!avatarMonitorActive && !interactivePrimaryStream.registeredDeviceId}
            lockStreamTarget={avatarMonitorActive || Boolean(interactivePrimaryStream.registeredDeviceId)}
            borderless={!isTerminalLikeLiveStream(interactivePrimaryStream)}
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
            role="status"
            aria-live="polite"
            data-load-state={isFailure ? 'failed' : 'loading'}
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
            </span>
            {isFailure ? (
              <button
                type="button"
                className="aglit-new-chat-primary-loading-retry"
                onClick={onRetry}
              >
                <RefreshCw size={14} aria-hidden="true" />
                Retry
              </button>
            ) : null}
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
    previous.employeeId === next.employeeId &&
    previous.employeeName === next.employeeName &&
    previous.streamControlSessionId === next.streamControlSessionId &&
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

const NEW_CHAT_PANEL_DEFAULT_WIDTH_PX = 380;
const NEW_CHAT_PANEL_MIN_WIDTH_PX = 320;
const NEW_CHAT_PANEL_MAX_WIDTH_PX = 720;

type EmployeeAssistantOption = {
  id: string;
  name?: string;
  shortDescription?: string;
  description?: string;
  examplePhrases?: ExamplePhraseWithTags[];
};

const toEmployeeExamplePhrases = (phrases: unknown): ExamplePhraseWithTags[] =>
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
  agent: Pick<EmployeeAssistantOption, 'id'>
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

const normalizeEmployeeDisplayName = (value: string | null | undefined): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const trimmed = value.trim();
  // Local identifies this computer; it is part of the employee's display name.
  if (/\(Local\)$/i.test(trimmed)) return trimmed;
  return trimmed;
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
  const proofPath = window.location.pathname + window.location.search;
  return isSessionProofImagePath(proofPath) ? <main className="flex h-full items-center justify-center overflow-auto p-4" aria-label="Session proof">
    <SecureImage src={proofPath} alt="Session proof" loading="eager" showRetry className="max-h-full max-w-full object-contain"
      fallback={<p role="status">Loading proof…</p>} errorFallback={<p role="alert">Couldn’t open this proof image.</p>} />
  </main> : <NewChatComposerPage />;
});

const NewChatComposerPage = React.memo(function NewChatComposerPage() {
  const chatSurfaceVisible = React.useContext(ChatSurfaceVisibleContext);
  const { visible: vmDisplayVisible, setVisible: setVmDisplayVisible } = React.useContext(VmDisplayVisibilityContext);
  const [streamToolbar, setStreamToolbar] = React.useState<HTMLDivElement | null>(null);
  const [deviceSelectorHost, setDeviceSelectorHost] = React.useState<HTMLDivElement | null>(null);
  React.useEffect(() => {
    // In-app navigation (a stream thumbnail elsewhere) changes the route without a remount.
    const reveal = () => {
      if (new URLSearchParams(window.location.search).get('desktopFullscreen') === '1') setVmDisplayVisible?.(true);
    };
    reveal();
    window.addEventListener('popstate', reveal);
    return () => window.removeEventListener('popstate', reveal);
  }, [setVmDisplayVisible]);
  // Keep the header anchored even while connection/loading replaces the composer.
  useMobileChatViewport();
  const isDocumentVisible = useDocumentVisibility();
  const isChatPageActive = usePageStore(state =>
    ['new-chat', 'home', 'chat'].includes(state.currentView)
  );
  const canStartDesktopStream = isDocumentVisible && isChatPageActive;
  const remoteHeaderDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const remoteHeaderSelectedDeviceId = useRemoteBootstrapStore(
    state => state.remoteHeaderSelectedDeviceId
  );
  const remoteRuntimeAuthReady = useRemoteBootstrapStore(state => state.remoteRuntimeAuthReady);
  const pairingRequired = useRemoteBootstrapStore(state => state.status === 'needs_2fa');
  const completePairing = useRemoteBootstrapStore(state => state.onTwoFactorComplete);
  const bootstrapRetryLabel = useRemoteBootstrapStore(state => state.retryLabel);
  const remoteBootstrapError = useRemoteBootstrapStore(state => state.error);
  const connectionFailure = useRemoteBootstrapStore(state => state.connectionFailure);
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

  const nativeAgent = React.useContext(NativeRuntimeAgentContext);
  const workspace = useNativeWorkspaceEmployees();
  const nativePeer = workspace.peer;
  const agents = useAgentStore(state => state.agents);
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
  const pushRemoteRoute = useRemoteRouteStore(state => state.pushRoute);
  const {
    selectedEmployee,
    isRemoteScopedPage,
    deviceId: taskRouteDeviceId,
  } = useRemoteEmployeeSelection();
  const effectiveRemoteDeviceId = nativePeer?.deviceId ?? (nativeAgent ? (isMobileNativeRuntimeView() ? mobileNativeRuntimeDeviceId() : `agent:${nativeAgent.id}`) : resolveSelectedRemoteDesktopDeviceId({
    headerDeviceId: remoteHeaderSelectedDeviceId,
    routeDeviceId,
    scopeDeviceId: remoteScopeDeviceId,
  }));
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
  const primaryAssistantId = nativeAgent?.id || installedLocalEmployeeId ||
    (remoteResolvedContext?.deviceId === effectiveRemoteDeviceId ? remoteResolvedContext.resolvedEmployeeId : null) || '';
  const [remotePrimaryAssistant, setRemotePrimaryAssistant] = React.useState<ApiAgent | null>(null);
  const endpointAssistantId = resolvedRemoteAssistantId({
    authReady: remoteScopeAuthReady,
    deviceId: effectiveRemoteDeviceId,
    context: remoteResolvedContext,
  });
  const endpointRootAssistantReady = isRemoteScopedPage &&
    endpointAssistantId === ROOT_EMPLOYEE_ID && remotePrimaryAssistant?.id === ROOT_EMPLOYEE_ID;
  React.useEffect(() => {
    if (!isRemoteScopedLocation()) {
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
  }, [endpointAssistantId, primaryAssistantId, selectedEmployee.id]);
  const availableEmployees = React.useMemo<EmployeeAssistantOption[]>(() => {
    if (nativeAgent) return [{
      id: nativeAgent.id,
      name: nativeAgent.name,
      examplePhrases: toEmployeeExamplePhrases(nativeAgent.examplePhrases),
      ...(nativeAgent.shortDescription ? {shortDescription: nativeAgent.shortDescription} : {}),
      ...(nativeAgent.description ? {description: nativeAgent.description} : {}),
    }];
    const scopedAgents = agents;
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
              selectedEmployee.name?.trim() ||
              'Assistant',
            ...(remoteResolvedContext?.resolvedAgentShortDescription?.trim() ||
            selectedEmployee.shortDescription?.trim()
              ? {
                  shortDescription:
                    remoteResolvedContext?.resolvedAgentShortDescription?.trim() ||
                    selectedEmployee.shortDescription?.trim(),
                  description:
                    remoteResolvedContext?.resolvedAgentShortDescription?.trim() ||
                    selectedEmployee.shortDescription?.trim(),
                }
              : {}),
            ...(Array.isArray(remoteResolvedContext?.resolvedAgentExamplePhrases) ||
            Array.isArray(selectedEmployee.examplePhrases)
              ? {
                  examplePhrases: toEmployeeExamplePhrases(
                    Array.isArray(remoteResolvedContext?.resolvedAgentExamplePhrases)
                      ? remoteResolvedContext.resolvedAgentExamplePhrases
                      : selectedEmployee.examplePhrases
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
        false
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
        remotePrimaryAssistant,
    remoteResolvedContext?.resolvedAgentExamplePhrases,
    remoteResolvedContext?.resolvedAgentName,
    remoteResolvedContext?.resolvedAgentShortDescription,
    selectedEmployee,
    isRemoteScopedPage,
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
    [effectiveRemoteDeviceId]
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
    () => availableEmployees.find(agent => agent.id === selectedAssistantId) || null,
    [selectedAssistantId, availableEmployees]
  );
  React.useEffect(() => {
    if (
      !isRemoteScopedPage ||
      !selectedAssistantId ||
      selectedAssistant ||
      availableEmployees.length === 0
    ) {
      return;
    }

    // A persisted employee or stored workspace primary can lag a code-backed
    // workspace package. Once the authoritative resource list is available,
    // recover to its primary/first valid employee instead of trapping the user
    // behind a repair card for an agent that cannot exist in this workspace.
    const nextAssistant =
      availableEmployees[0];
    if (nextAssistant?.id && nextAssistant.id !== selectedAssistantId) {
      setSelectedAssistantId(nextAssistant.id);
    }
  }, [
    isRemoteScopedPage,
    selectedAssistant,
    selectedAssistantId,
    availableEmployees,
  ]);
  const themedEmployeeId =
    (isRemoteScopedPage || isElectronDesktopContext()
      ? [selectedAssistant?.id, selectedAssistantId, primaryAssistantId]
          .find(id => id && id !== ROOT_EMPLOYEE_ID) || ''
      : selectedAssistant?.id || selectedAssistantId || primaryAssistantId || ROOT_EMPLOYEE_ID);
  const employeeId = themedEmployeeId;
  const activeRouteSessionId = resolveChatSessionId(
    routeView === 'chat' ? routeSessionId?.trim() || null : null
  );
  const concreteRouteSessionId = activeRouteSessionId;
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
  // Native workspace switches keep the shell URL. A verified peer still owns
  // the same device-scoped desktop as that computer's web route.
  const isDeviceScopedDesktop = isRemoteScopedRoute || Boolean(nativePeer);
  const useLocalDesktopTransport = !nativePeer && (Boolean(nativeAgent) || (
    isElectronDesktopContext() && !isRemoteScopedRoute &&
    (!effectiveRemoteDeviceId || effectiveRemoteDeviceId === `agent:${employeeId}`)
  ));
  // Host guests and remote computers have a separate display. The local
  // Electron shell must not automatically stream the display it sits on.
  const suppressLocalDesktopPreview = isElectronDesktopContext() &&
    !isPrivateNativeRuntimeView() && useLocalDesktopTransport && !isRemoteScopedRoute;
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
  const voiceSettingsScope = JSON.stringify([sessionLaunchEmployeeId, effectiveRemoteDeviceId, remoteScopeAuthReady]);
  const [voiceSettings, setVoiceSettings] = React.useState<{
    scope: string;
    settings: ApiAgent['providerSettings'];
  }>();
  React.useEffect(() => {
    if (nativeAgent) return;
    if (!sessionLaunchEmployeeId || (isRemoteScopedPage && !remoteScopeAuthReady)) return;
    let cancelled = false;
    void runtimeAPI.getAgent(sessionLaunchEmployeeId).then(agent => {
      if (!cancelled) setVoiceSettings({
        scope: voiceSettingsScope,
        settings: agent?.providerSettings,
      });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [nativeAgent, sessionLaunchEmployeeId, voiceSettingsScope, isRemoteScopedPage, remoteScopeAuthReady]);
  const scopedVoiceSettings = voiceSettings?.scope === voiceSettingsScope ? voiceSettings : undefined;
  const currentVoiceSettings = nativeAgent ? nativeAgent.providerSettings : scopedVoiceSettings?.settings;
  const resolvedVoiceProvider: string | null | undefined = nativeAgent || scopedVoiceSettings
    ? currentVoiceSettings?.chatProvider ?? null
    : undefined;
  const composerVoiceAvailable = useCodexVoiceAvailability(
    resolvedVoiceProvider === null || resolvedVoiceProvider === 'system' ? systemVoiceProvider : resolvedVoiceProvider,
    mobileNativeRuntimeVoiceAvailable(),
    sessionLaunchEmployeeId,
    currentVoiceSettings?.chatEndpointId
  );
  const isProjectsPage = /^\/projects\/*$/.test(window.location.pathname);
  // An Ask chat opened from Tasks or Projects keeps that page beside it on wide screens.
  const companionPage = useChatCompanionPageStore(state => (routeSessionId ? state.pages[routeSessionId] : undefined));
  const companionProjectView = useChatCompanionPageStore(state => (routeSessionId ? state.projectViews[routeSessionId] : undefined));
  const companionShowingDesktop = useChatCompanionPageStore(state => Boolean(routeSessionId && state.showingDesktop[routeSessionId]));
  const setCompanionPage = useChatCompanionPageStore(state => state.setPage);
  const showCompanionDesktop = useChatCompanionPageStore(state => state.showDesktop);
  // Page streams (Tasks, Projects) draw over the stage placeholder or their thumbnail frame.
  const setPageStreamStage = useChatCompanionPageStore(state => state.setStage);
  const setPageStreamThumbnail = useChatCompanionPageStore(state => state.setThumbnail);
  const [companionHost, setCompanionHost] = React.useState<HTMLDivElement | null>(null);
  const [companionThumbnail, setCompanionThumbnail] = React.useState<HTMLDivElement | null>(null);
  React.useEffect(() => {
    setPageStreamStage(companionHost, companionHost ? companionPage ?? null : null);
    return () => setPageStreamStage(null, null);
  }, [companionHost, companionPage, setPageStreamStage]);
  React.useEffect(() => {
    setPageStreamThumbnail(companionThumbnail, companionThumbnail ? companionPage ?? null : null);
    return () => setPageStreamThumbnail(null, null);
  }, [companionThumbnail, companionPage, setPageStreamThumbnail]);
  // Project actions stay available while the Projects page is beside its chat.
  const isProjectsSurface = isProjectsPage || companionPage === 'projects';
  const installedLaunchEmployeeId = React.useMemo(() => {
    const candidates = [sessionLaunchEmployeeId, primaryAssistantId];
    for (const candidate of candidates) {
      const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
      if (!trimmed) {
        continue;
      }
      if (trimmed === ROOT_EMPLOYEE_ID && !endpointRootAssistantReady) {
        continue;
      }
      return trimmed;
    }
    return null;
  }, [endpointRootAssistantReady, primaryAssistantId, sessionLaunchEmployeeId]);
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
    Boolean(nativePeer) || remoteRuntimeAuthReady || hasCurrentMobileRemoteAuthMaterial;
  // Keep chat lifecycle updates connected in background tabs. Desktop capture
  // is visibility-gated separately and does not need a background viewer.
  useActiveSessionsStream(!isRemoteScopedRoute || remoteScopedAgentReady);
  // Deterministic remote shell precedence after the top-level auth boundary:
  // concrete chat route > route-scoped recovery/loading > new-chat workspace shell.
  // A concrete session id is immutable routing context, so asynchronous workspace
  // discovery must never replace it with the generic workspace/new-chat surface.
  const hasConcreteChatRoute = Boolean(concreteRouteSessionId);
  const isConcreteChatRuntimePending = Boolean(
    isRemoteScopedPage &&
    hasConcreteChatRoute &&
    !remoteScopedAgentReady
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
  const shouldShowEmployeeLoading =
    isRemoteScopedPage && !hasConcreteChatRoute && !effectiveRemoteDeviceId;
  const employeeConnectionPending =
    isRemoteScopedPage && (pairingRequired || shouldShowEmployeeLoading || !remoteScopedDesktopStreamAuthReady);
  React.useEffect(() => {
    if (typeof window === 'undefined' || !isRemoteScopedPage) {
      return;
    }
    (window as any).__AGLIT_MAIN_DEBUG__ = {
      sourceMarker: 'NewChatPage',
      shouldShowEmployeeLoading,
        remoteScopedAgentReady,
      sessionLaunchEmployeeId,
      primaryAssistantId,
      selectedAssistantId,
      workspaceAgentCount: availableEmployees.length,
        selectedEmployeeId: selectedEmployee.id,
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
    isRemoteScopedPage,
    primaryAssistantId,
    remoteHeaderSelectedDeviceId,
    remoteResolvedContext,
    remoteScopeDeviceId,
    remoteScopedAgentReady,
    routeDeviceId,
    selectedAssistantId,
    selectedEmployee.id,
    shouldShowEmployeeLoading,
    availableEmployees.length,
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
  const selectedAgentRecordName = selectedAgentRecord?.name?.trim();
  const agentDisplayName =
    nativeAgent ? nativeAgent.name?.trim() || 'Your mini computer' :
    (employeeId === primaryAssistantId
      ? normalizeEmployeeDisplayName(selectedEmployee.name) ||
        normalizeEmployeeDisplayName(remotePrimaryAssistant?.name?.trim()) ||
                'Assistant'
      : selectedAssistant?.name?.trim() || selectedAgentRecordName) ||
        normalizeEmployeeDisplayName(selectedEmployee.name) ||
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
  const isResolvedPrimaryAssistant = Boolean(
    remoteResolvedContext?.resolvedEmployeeId &&
    matchesPrimaryAssistantEmployeeId(primaryAssistantId, {
      id: remoteResolvedContext.resolvedEmployeeId,
    })
  );
  const normalizedPrimaryAssistantName = normalizeEmployeeDisplayName(
    selectedEmployee.name ||
      remotePrimaryAssistant?.name ||
      primaryAssistantAgentRecord?.name
  )?.toLowerCase();
  const isNamedPrimaryAssistant =
    Boolean(normalizedPrimaryAssistantName) &&
    [
      remoteResolvedContext?.resolvedAgentName,
      selectedAssistant?.name,
      selectedAgentRecordName,
    ].some(
      name => normalizeEmployeeDisplayName(name)?.toLowerCase() === normalizedPrimaryAssistantName
    );
  const fallbackEmployeeExamplePhrases =
    matchesPrimaryAssistantEmployeeId(primaryAssistantId, { id: employeeId }) ||
    isResolvedPrimaryAssistant ||
    isNamedPrimaryAssistant
      ? selectedEmployee.examplePhrases
      : undefined;
  const fallbackPrimaryAssistantAgentExamplePhrases =
    fallbackEmployeeExamplePhrases !== undefined
      ? primaryAssistantAgentRecord?.examplePhrases
      : undefined;
  const agentExamplePhrases = React.useMemo(
    () =>
      nativeAgent ? collectConfiguredExamplePhraseStrings(nativeAgent.examplePhrases) : collectConfiguredExamplePhraseStrings(
        selectedAssistant?.examplePhrases,
        selectedAgentRecord?.examplePhrases,
        remoteResolvedContext?.resolvedAgentExamplePhrases,
        remotePrimaryAssistant?.examplePhrases,
        fallbackEmployeeExamplePhrases,
        fallbackPrimaryAssistantAgentExamplePhrases
      ),
    [
      nativeAgent,
      fallbackEmployeeExamplePhrases,
      fallbackPrimaryAssistantAgentExamplePhrases,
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
  const legacyComposerDraftStorageKey = React.useMemo(
    () =>
      buildMobileComposerDraftStorageKey(
        submissionAccount,
        routeDeviceId ?? remoteScopeDeviceId
      ),
    [
      submissionAccount,
      remoteScopeDeviceId,
      routeDeviceId,
    ]
  );
  const newChatDraftStorageKey = submissionAccount
    ? `${NEW_CHAT_DRAFT_STORAGE_PREFIX}:${encodeURIComponent(submissionAccount)}`
    : null;
  const [draft, setDraft] = React.useState(() =>
    readNewChatDraft(newChatDraftStorageKey, legacyComposerDraftStorageKey) ?? ''
  );
  const startedComposerPreload = React.useRef(false);
  const handleDraftChange = React.useCallback((nextDraft: string) => {
    if (!startedComposerPreload.current && nextDraft.trim()) {
      startedComposerPreload.current = true;
      // A typed draft can be submitted soon. Keep this work off the cold composer path.
      void Promise.all([loadSubmissionPreview(), loadRemoteChatPage()]).catch(() => {
        startedComposerPreload.current = false;
      });
    }
    persistNewChatDraft(newChatDraftStorageKey, nextDraft);
    setDraft(nextDraft);
  }, [newChatDraftStorageKey]);
  const mobileDraftScopeRef = React.useRef({
    key: newChatDraftStorageKey, generation: 0, revision: 0, value: draft,
    legacyKey: legacyComposerDraftStorageKey,
  });
  if (mobileDraftScopeRef.current.key !== newChatDraftStorageKey) {
    const restoredDraft = readNewChatDraft(newChatDraftStorageKey, legacyComposerDraftStorageKey) ?? '';
    mobileDraftScopeRef.current = {
      key: newChatDraftStorageKey,
      generation: mobileDraftScopeRef.current.generation + 1,
      revision: 0,
      value: restoredDraft,
      legacyKey: legacyComposerDraftStorageKey,
    };
    // Reset before commit so the previous account's text cannot paint or persist in this scope.
    setDraft(restoredDraft);
  } else if (mobileDraftScopeRef.current.value !== draft) {
    mobileDraftScopeRef.current.value = draft;
    mobileDraftScopeRef.current.revision += 1;
  }
  const [mobileDraftReadyGeneration, setMobileDraftReadyGeneration] = React.useState<number | null>(null);
  React.useEffect(() => {
    const { generation, legacyKey, revision } = mobileDraftScopeRef.current;
    if (!newChatDraftStorageKey || readNewChatDraft(newChatDraftStorageKey, legacyKey) !== null) {
      setMobileDraftReadyGeneration(generation);
      return;
    }
    let cancelled = false;
    void requestMobileComposerDraftFromNative(newChatDraftStorageKey).then(async savedDraft => {
      if (cancelled || mobileDraftScopeRef.current.generation !== generation) return;
      const restoredDraft = savedDraft ?? (legacyKey ? await requestMobileComposerDraftFromNative(legacyKey) : null);
      if (cancelled || mobileDraftScopeRef.current.generation !== generation) return;
      if (mobileDraftScopeRef.current.revision === revision && restoredDraft !== null) {
        setDraft(restoredDraft);
      }
      setMobileDraftReadyGeneration(generation);
    });
    return () => { cancelled = true; };
  }, [newChatDraftStorageKey]);
  React.useEffect(() => {
    // Do not overwrite native-only saved text with the empty initial composer while restoring.
    // A new user edit owns this scope immediately and supersedes any delayed restore.
    if (mobileDraftReadyGeneration !== mobileDraftScopeRef.current.generation &&
      mobileDraftScopeRef.current.revision === 0) return;
    persistNewChatDraft(newChatDraftStorageKey, draft);
    if (newChatDraftStorageKey) {
      persistMobileComposerDraftToNative(newChatDraftStorageKey, draft);
    }
  }, [draft, newChatDraftStorageKey, mobileDraftReadyGeneration, mobileEmbedRevision]);
  const [draftSessionId, setDraftSessionId] = React.useState<string | null>(null);
  const [desktopStreamStartState, setDesktopStreamStartState] = React.useState<
    'idle' | 'starting' | 'ready' | 'error'
  >('idle');
  // Why the one-line notice is showing; the wording is built where the card is rendered.
  const [desktopStreamStartMessage, setDesktopStreamStartMessage] = React.useState<
    'offline' | 'gave-up' | null
  >(null);
  const [desktopStreamReconnecting, setDesktopStreamReconnecting] = React.useState(false);
  const desktopStreamStartFailuresRef = React.useRef(0);
  const desktopStreamScopeRestartsRef = React.useRef(0);
  // Every failed desktop start comes through here. A scope-changed abort is not a failure:
  // the caller drops the attempt and starts again for the current device and account.
  // Anything else is logged for testers and retried quietly behind "Reconnecting…"; the
  // offline line appears only when the computer is known to be unreachable or the whole
  // backoff ladder has been used up.
  const noteDesktopStreamStartFailure = React.useCallback(
    (error: unknown, ids: FailureIds): DesktopStreamStartFailure => {
      let kind = classifyDesktopStreamStartFailure(error);
      if (kind === 'scope-changed') {
        desktopStreamScopeRestartsRef.current += 1;
        // A scope that never settles must not restart forever without a pause.
        if (desktopStreamScopeRestartsRef.current <= 3) return kind;
        kind = 'transient';
      }
      desktopStreamStartFailuresRef.current += 1;
      reportLoadFailure({ what: 'desktop-stream', reason: desktopStreamStartFailureReason(error), ...ids });
      if (kind === 'offline' ||
          desktopStreamStartFailuresRef.current > DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS.length) {
        setDesktopStreamReconnecting(false);
        setDesktopStreamStartState('error');
        setDesktopStreamStartMessage(kind === 'offline' ? 'offline' : 'gave-up');
      } else {
        setDesktopStreamReconnecting(true);
        setDesktopStreamStartState('idle');
        setDesktopStreamStartMessage(null);
      }
      return kind;
    },
    []
  );
  const desktopStreamAutostartSessionRef = React.useRef<string | null>(null);
  const [desktopAutostartLeaseRetryVersion, setDesktopAutostartLeaseRetryVersion] =
    React.useState(0);
  const desktopAutostartLeaseRetryTimerRef = React.useRef<number | null>(null);
  const desktopAutostartFailureCountsRef = React.useRef<Map<string, number>>(new Map());
  const desktopStreamStartPromiseRef =
    React.useRef<Promise<DesktopStreamStartResult | null> | null>(null);
  const desktopAutostartWaitingRef = React.useRef(false);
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
    // A reload or closed tab ends this page's pending start. Leaving its lease
    // behind made the next page wait out the rest of the 30 s TTL (~28 s blank).
    const releaseOwnedLeases = () => {
      try {
        for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
          const key = window.localStorage.key(index);
          if (key?.startsWith(DESKTOP_AUTOSTART_LEASE_PREFIX)) {
            releaseDesktopAutostartLease(key, desktopAutostartOwnerIdRef.current);
          }
        }
      } catch {
        // Storage unavailable: the lease TTL still bounds the wait.
      }
    };
    window.addEventListener('pagehide', releaseOwnedLeases);
    return () => window.removeEventListener('pagehide', releaseOwnedLeases);
  }, []);
  React.useEffect(() => {
    if (isDocumentVisible || desktopAutostartLeaseRetryTimerRef.current === null) {
      return;
    }
    window.clearTimeout(desktopAutostartLeaseRetryTimerRef.current);
    desktopAutostartLeaseRetryTimerRef.current = null;
    desktopStreamAutostartSessionRef.current = null;
  }, [isDocumentVisible]);
  React.useEffect(() => {
    // Only while recovery is in progress: a healthy stream must not be restarted by a focus.
    const reconnectNow = () => {
      if (document.visibilityState === 'hidden' || desktopStreamStartFailuresRef.current === 0) return;
      if (desktopAutostartLeaseRetryTimerRef.current !== null) {
        window.clearTimeout(desktopAutostartLeaseRetryTimerRef.current);
        desktopAutostartLeaseRetryTimerRef.current = null;
      }
      desktopAutostartFailureCountsRef.current.clear();
      desktopStreamStartFailuresRef.current = 0;
      desktopStreamAutostartSessionRef.current = null;
      setDesktopStreamStartMessage(null);
      setDesktopStreamReconnecting(true);
      setDesktopStreamStartState(current => (current === 'error' ? 'idle' : current));
      setDesktopAutostartLeaseRetryVersion(version => version + 1);
    };
    window.addEventListener('online', reconnectNow);
    document.addEventListener('visibilitychange', reconnectNow);
    return () => {
      window.removeEventListener('online', reconnectNow);
      document.removeEventListener('visibilitychange', reconnectNow);
    };
  }, []);
  React.useEffect(() => {
    // A notice about one computer must not follow the person to the next selection.
    desktopStreamStartFailuresRef.current = 0;
    setDesktopStreamReconnecting(false);
    setDesktopStreamStartMessage(null);
    setDesktopStreamStartState(current => (current === 'error' ? 'idle' : current));
  }, [effectiveRemoteDeviceId, employeeId]);
  const [initializingSession, setInitializingSession] = React.useState(false);
  const [launchingText, setLaunchingText] = React.useState(false);
  const { pendingSubmission, beginSubmission, hideSubmission, endSubmission } =
    useNewChatSubmissionPreview();
  // A submitted first turn already lays the page out as its open chat; only the
  // session id is still on its way.
  const chatPanelPending = Boolean(pendingSubmission && !pendingSubmission.windowed);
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
  const [focusedLiveStreamId, setFocusedLiveStreamId] = React.useState<string | null>(null);
  const [participantDesktopOpenScope, setParticipantDesktopOpenScope] = React.useState<
    string | null
  >(null);
  const [fullscreenLiveStreamId, setFullscreenLiveStreamId] = React.useState<string | null>(null);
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
  const streamSessionIdRef = React.useRef<string | null>(null);
  const chatDrawerElementRef = React.useRef<HTMLElement | null>(null);
  const [chatPanelWidth, setChatPanelWidth] = React.useState(NEW_CHAT_PANEL_DEFAULT_WIDTH_PX);
  const lastStreamEmployeeKeyRef = React.useRef<string | null>(null);
  const desktopFullscreenLaunchRef = React.useRef<{ scope: string; streamId: string | null } | null>(null);
  const [chatsDrawerOpen, setChatsDrawerOpen] = React.useState(false);
  const openMiniChat = useWebChatDockStore(state => state.openChat);
  const draftSessionPromiseRef = React.useRef<Promise<string | null> | null>(null);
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



  const resolvedDesktopEmployeeId = useDeviceDesktopEmployeeId({
    deviceId: effectiveRemoteDeviceId,
  });
  const deviceDesktopEmployeeId = nativePeer?.agent.id ?? resolvedDesktopEmployeeId;
  const streamOnlySessionId = React.useMemo(() => {
    return buildRemoteDesktopStreamSessionId({
      employeeId: stableSessionLaunchEmployeeId,
      deviceId: useLocalDesktopTransport ? null : effectiveRemoteDeviceId,
      remoteScoped: isDeviceScopedDesktop,
    });
  }, [useLocalDesktopTransport, effectiveRemoteDeviceId, isDeviceScopedDesktop, stableSessionLaunchEmployeeId]);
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
  const preferredHasStreams = useLiveStreamStore(state =>
    !!preferredStreamSessionId && hasLiveStreamEntries(state.streams[preferredStreamSessionId])
  );
  const streamSessionId = isDeviceScopedDesktop
    ? streamOnlySessionId
    : preferredHasStreams
      ? preferredStreamSessionId
      : (preservedStreamSessionId ?? preferredStreamSessionId);
  const todoSessionId = activeRouteSessionId ?? draftSessionId;
  const todoScope = JSON.stringify([employeeId, effectiveRemoteDeviceId, todoSessionId]);
  const todoRefreshRef = React.useRef({ scope: todoScope, requestId: 0 });
  const [todoSnapshot, setTodoSnapshot] = React.useState<{
    scope: string;
    items: SessionTodoItem[];
  } | null>(null);
  const queuedMessages = React.useMemo(
    () => (todoSnapshot?.scope === todoScope ? todoSnapshot.items : []),
    [todoScope, todoSnapshot]
  );
  const queuedPendingCount = React.useMemo(
    () => deriveQueuedTodoPendingCount({ items: queuedMessages }) ?? 0,
    [queuedMessages]
  );
  React.useLayoutEffect(() => {
    todoRefreshRef.current = { scope: todoScope, requestId: 0 };
    return () => {
      todoRefreshRef.current = { scope: '', requestId: 0 };
    };
  }, [todoScope]);
  const attachmentSessionId =
    activeRouteSessionId ?? draftSessionId ?? PENDING_NEW_CHAT_SESSION_KEY;
  const attachmentKey = useAttachmentStorageKey(attachmentSessionId, effectiveRemoteDeviceId);
  // The left composer starts a new chat even while the right pane is open.
  const composerAttachmentSessionId = draftSessionId ?? PENDING_NEW_CHAT_SESSION_KEY;
  const composerAttachmentKey = useAttachmentStorageKey(composerAttachmentSessionId, effectiveRemoteDeviceId);
  const pendingDraftAttachmentKey = useAttachmentStorageKey(PENDING_NEW_CHAT_SESSION_KEY, effectiveRemoteDeviceId);
  const requestedProjectEmployeeId = installedLaunchEmployeeId || sessionLaunchEmployeeId || employeeId;
  // The composer and Projects must use the same admitted phone identity.
  // A template or a restored route can precede the actual native employee.
  const localPhone = !nativePeer && useLocalDesktopTransport && isMobileNativeRuntimeView();
  const phoneOwner = localPhone && effectiveRemoteDeviceId && effectiveRemoteDeviceId === mobileNativeRuntimeDeviceId() &&
    nativeAgent && nativeAgent.id === mobileNativeRuntimeEmployeeId() ? nativeAgent.id : null;
  const projectEmployeeId = isRemoteScopedRoute && !remoteScopeAuthReady ? null
    : localPhone ? phoneOwner
    : isProjectsSurface || requestedProjectEmployeeId === ROOT_EMPLOYEE_ID
      ? (isRemoteScopedRoute ? deviceDesktopEmployeeId : installedLocalEmployeeId)
      : requestedProjectEmployeeId;
  const projectDeviceId = isProjectsSurface || localPhone ? effectiveRemoteDeviceId : selectedLiveStreamDeviceId;
  const newChatProjectScope = JSON.stringify([submissionAccount, effectiveRemoteDeviceId ?? 'local', projectEmployeeId, isProjectsSurface ? projectEmployeeId : selectedEmployee.id]);
  const projectScopeKey = isProjectsSurface ? `code:${newChatProjectScope}` : newChatProjectScope;
  const [selectedProjectDirectory, selectProjectDirectory, registeredProjects, projectPreferenceError, projectDirectoryLabel, registeredProjectId, registeredProjectSource, projectIdToRemember, selectedProjectSurface, projectCatalog, restoringProject] = useNewChatProjectDirectory(projectScopeKey, {
    // A restored chat uses its saved workspace. Avoid probing every paired
    // computer for a hidden composer unless the user opens Projects.
    employeeId: localPhone && concreteRouteSessionId && !isProjectsSurface ? null : projectEmployeeId,
    deviceId: projectDeviceId, teamId: selectedEmployee.teamId || undefined, reviewOnly: isProjectsSurface,
    displayKey: JSON.stringify([submissionAccount, effectiveRemoteDeviceId ?? 'local', selectedEmployee.id, isProjectsSurface]),
  });
  const projectOncallKey = `aglit.project-oncall.v2:${JSON.stringify([submissionAccount ?? getRemoteUserEmail(), registeredProjectId ?? selectedProjectDirectory])}`;
  const projectTargetKey = JSON.stringify([projectOncallKey, projectEmployeeId, projectDeviceId, selectedEmployee.teamId, selectedProjectDirectory,
    registeredProjectSource?.device_id, registeredProjectSource?.employee_id]);
  const projectTargetKeyRef = React.useRef(projectTargetKey);
  // Owner-only project actions follow the computer's `owned` flag (this account enrolled it).
  // A computer missing from the list keeps them; the computer still refuses a non-owner.
  const ownsProjectComputer = (deviceId: string | null | undefined) => {
    const device = deviceId ? remoteHeaderDevices.find(entry => entry.deviceId === deviceId) : undefined;
    return !device || device.owned === true;
  };
  const ownsProjectSource = ownsProjectComputer(registeredProjectSource?.device_id ?? projectDeviceId);
  const ownsProjectDevice = ownsProjectComputer(projectDeviceId);
  projectTargetKeyRef.current = projectTargetKey;
  const [projectPickerOpen, setProjectPickerOpen] = React.useState(false);
  const createdSessionDirectoriesRef = React.useRef<Record<string, string | null>>({});
  const draftProjectDirectoryRef = React.useRef<string | null>(null);
  const draftAttachmentScopeKey = JSON.stringify([pendingDraftAttachmentKey, selectedEmployee.id]);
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
    normalizePendingAttachments(state.attachments[composerAttachmentKey])
  );
  const pendingAttachment = pendingAttachments[0] ?? null;
  const hasCurrentDesktop = useLiveStreamStore(state =>
    !!streamSessionId && Object.values(state.streams[streamSessionId] ?? {}).some(isDesktopLiveStream)
  );
  // A frame from another session must not render the whole workspace. Cache
  // each session's best desktop until that session's immutable map changes.
  const selectLatestDesktop = React.useMemo(() => {
    type Candidate = { id: string; score: number };
    const candidates = new WeakMap<LiveStreamState['streams'][string], Candidate | null>();
    return ({ streams }: LiveStreamState) => {
      let best: Candidate | null = null;
      for (const sessionId in streams) {
        const map = streams[sessionId];
        if (!map) continue;
        let candidate = candidates.get(map);
        if (candidate === undefined) {
          candidate = null;
          for (const stream of Object.values(map)) {
            const id = stream.sessionId || sessionId;
            if (!isDesktopLiveStream(stream) || isElectronDefaultStreamOnlySession(id)) continue;
            if (isRemoteScopedRoute && !liveStreamSessionBelongsToRemoteDevice({
              sessionId: id, deviceId: selectedLiveStreamDeviceId,
            })) continue;
            const timestamp = typeof stream.updatedAt === 'number' ? stream.updatedAt :
              typeof stream.timestamp === 'number' ? stream.timestamp : 0;
            const score = (stream.status === 'running' ? 10_000_000_000_000 : 0) + timestamp;
            if (!candidate || score > candidate.score) candidate = { id, score };
          }
          candidates.set(map, candidate);
        }
        if (candidate && (!best || candidate.score > best.score)) best = candidate;
      }
      return best?.id ?? null;
    };
  }, [isElectronDefaultStreamOnlySession, isRemoteScopedRoute, selectedLiveStreamDeviceId]);
  const latestDesktopStreamSessionId = useLiveStreamStore(selectLatestDesktop);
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
  const displayedMaps = useLiveStreamStore(useShallow((state: LiveStreamState) =>
    streamSessionIdsForDisplay.map(id => state.streams[id])
  ));
  const liveStreams = React.useMemo<LiveStream[]>(() => {
    const streams: LiveStream[] = [];
    const seen = new Set<string>();
    for (const [index, sessionId] of streamSessionIdsForDisplay.entries()) {
      const streamMap = displayedMaps[index];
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
  }, [displayedMaps, streamSessionIdsForDisplay]);
  const liveStreamsRef = React.useRef<LiveStream[]>([]);
  React.useEffect(() => {
    streamSessionIdRef.current = streamSessionId ?? null;
  }, [streamSessionId]);
  React.useEffect(() => {
    liveStreamsRef.current = liveStreams;
  }, [liveStreams]);
  React.useEffect(() => {
    if (streamSessionId && hasCurrentDesktop) setPreservedStreamSessionId(streamSessionId);
  }, [hasCurrentDesktop, streamSessionId]);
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
      if (!isHostDesktopStream(stream)) {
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
  // Clear the old surface before accepting a thumbnail's focus request on the new device.
  const streamSurfaceEmployeeId = isRemoteScopedRoute ? stableSessionLaunchEmployeeId : selectedAssistantId;
  React.useEffect(() => {
    const employeeKey = `${effectiveRemoteDeviceId || 'local'}:${streamSurfaceEmployeeId || ''}`;
    if (lastStreamEmployeeKeyRef.current === employeeKey) return;
    const previousEmployeeKey = lastStreamEmployeeKeyRef.current;
    lastStreamEmployeeKeyRef.current = employeeKey;
    if (previousEmployeeKey === null) return;
    desktopFullscreenLaunchRef.current = null;
    setPreservedStreamSessionId(null);
    setFocusedLiveStreamId(null);
    setFullscreenLiveStreamId(null);
    liveStreamHydrationStateRef.current = {};
  }, [effectiveRemoteDeviceId, streamSurfaceEmployeeId]);
  React.useEffect(() => {
    if (!focusedLiveStreamRequest) {
      return;
    }
    const requestSessionId = focusedLiveStreamRequest.sessionId.trim();
    const matchesDeviceDesktopOwner = isRemoteScopedRoute &&
      requestSessionId === streamOnlySessionId &&
      focusedLiveStreamRequest.employeeId === deviceDesktopEmployeeId;
    if ((focusedLiveStreamRequest.deviceId && focusedLiveStreamRequest.deviceId !== selectedLiveStreamDeviceId) ||
        (focusedLiveStreamRequest.employeeId &&
          focusedLiveStreamRequest.employeeId !== stableSessionLaunchEmployeeId &&
          !matchesDeviceDesktopOwner)) {
      return;
    }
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
    if (focusedLiveStreamRequest.fullscreen) {
      setFullscreenLiveStreamId(focusedLiveStreamRequest.streamId);
    } else if (focusedLiveStreamRequest.fullscreen === false) {
      setFullscreenLiveStreamId(null);
      setVmDisplayVisible?.(true);
    }
    clearFocusedLiveStreamRequest(focusedLiveStreamRequest.nonce);
  }, [
    activeRouteSessionId,
    clearFocusedLiveStreamRequest,
    concreteRouteSessionId,
    deviceDesktopEmployeeId,
    focusedLiveStreamRequest,
    setVmDisplayVisible,
    isRemoteScopedRoute,
    liveStreams,
    selectedLiveStreamDeviceId,
    stableSessionLaunchEmployeeId,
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
  const isMobileEmbeddedNewChat = detectMobileEmbed();
  // The new-chat composer shows the employee's desktop behind it on every route,
  // including the web employee chat route (/chats?employeeId=...). 6ca3b89bb3 had
  // skipped that feed on the empty composer, which left New Chat with no desktop
  // at all; Allen asked for it back (2026-11-29).
  // The phone's own Mini Computer loads in place like any other employee
  // desktop. e1dc8d7b04 replaced it with a tap-to-open launcher; Allen asked
  // for the embedded view back (2026-12-14).
  // Suppress automatic capture before a viewer can feed this screen back into itself.
  const sourceDevice = useDesktopSourceDevice(
    isRemoteScopedRoute && !nativePeer && !isPrivateNativeRuntimeView() && !isElectronDesktopContext()
  );
  const deferSelfPreview = isLocalDesktop(sourceDevice, effectiveRemoteDeviceId) &&
    !readDeviceViewLaunchIntent({ employeeId, deviceId: effectiveRemoteDeviceId }).registeredDeviceId;
  const allowAutomaticDesktopPreview = !deferSelfPreview;
  const embeddedLiveStream = React.useMemo(
    () =>
      (isRemoteScopedRoute ? desktopLiveStream : null) ??
      (isAppLikeLiveStream(focusedLiveStream) ? null : focusedLiveStream) ??
      desktopLiveStream ??
      (isMobileEmbeddedNewChat
        ? (liveStreams.find(isDesktopLiveStream) ?? liveStreams[0] ?? null)
        : null) ??
      liveStreams[0] ??
      null,
    [
      desktopLiveStream,
      focusedLiveStream,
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
  const routeTerminal = useLiveStreamStore(state =>
    concreteRouteSessionId && fullscreenLiveStreamId
      ? state.streams[concreteRouteSessionId]?.[fullscreenLiveStreamId] : null
  );
  const expandedLiveStream = React.useMemo(() => {
    const displayed = liveStreams.find(stream => stream.streamId === fullscreenLiveStreamId);
    if (displayed) return displayed;
    // A terminal is owned by the open chat, rather than the device desktop session.
    const terminal = routeTerminal;
    return isTerminalLikeLiveStream(terminal) &&
      terminal?.sessionId === concreteRouteSessionId &&
      terminal.employeeId === stableSessionLaunchEmployeeId ? terminal : null;
  }, [fullscreenLiveStreamId, liveStreams, routeTerminal, concreteRouteSessionId,
    stableSessionLaunchEmployeeId]);
  const streamStageElementRef = React.useRef<HTMLDivElement | null>(null);
  const [avatarMonitorTarget, setAvatarMonitorTarget] = React.useState<HTMLElement | null>(null);
  useAvatarMonitorPlacement(streamStageElementRef, avatarMonitorTarget);
  React.useEffect(() => {
    if (avatarMonitorTarget && fullscreenLiveStreamId) setFullscreenLiveStreamId(null);
  }, [avatarMonitorTarget, fullscreenLiveStreamId]);
  const isCompactStreamViewport = useCompactStreamViewport();
  const handleFocusLiveStream = React.useCallback(
    (targetSessionId: string | null, streamId: string, options?: { requestRetry?: boolean; fullscreen?: boolean }) => {
      if (!streamId) {
        return;
      }
      if (openNativeMobileDesktop(liveStreams.find(stream => stream.streamId === streamId))) return;
      setFocusedLiveStreamId(streamId);
      if (options?.fullscreen || isCompactStreamViewport) {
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
  const [streamAudit, setStreamAudit] = React.useState<{
    stream: LiveStream;
    sessionId: string | null;
    deviceId: typeof selectedLiveStreamDeviceId;
  } | null>(null);
  const [desktopStageTarget, setDesktopStageTarget] = React.useState<{
    stream: LiveStream;
    sessionId: string | null;
    employeeId: string | null;
    deviceId?: string | null;
  } | null>(null);
  const selectMountedDesktop = React.useCallback((target: NonNullable<typeof desktopStageTarget>, fullscreen = isCompactStreamViewport) => {
    setDesktopStageTarget(target);
    setFocusedLiveStreamId(target.stream.streamId);
    setFullscreenLiveStreamId(fullscreen ? target.stream.streamId : null);
    setVmDisplayVisible?.(true);
  }, [isCompactStreamViewport, setVmDisplayVisible]);
  React.useLayoutEffect(() => {
    setDesktopStageTarget(null);
  }, [submissionAccount, selectedLiveStreamDeviceId, stableSessionLaunchEmployeeId]);
  const streamTileOpenRequest = React.useRef(0);
  React.useEffect(() => {
    setStreamAudit(null);
    // An explicit desktop tab survives chat session changes on this device.
    return () => { streamTileOpenRequest.current += 1; };
  }, [selectedLiveStreamDeviceId, stableSessionLaunchEmployeeId, streamSessionId]);
  const handleSelectLiveStreamTile = React.useCallback(
    (streamId: string, requestedSessionId?: string | null) => {
      const request = ++streamTileOpenRequest.current;
      setParticipantDesktopOpenScope(null);
      setStreamAudit(null);
      // A chosen stream takes the stage from a Tasks or Projects page stream.
      if (routeSessionId) showCompanionDesktop(routeSessionId, true);
      const selectedStream = liveStreams.find(
        stream => stream.streamId === streamId &&
          (!requestedSessionId || !stream.sessionId || stream.sessionId === requestedSessionId)
      ) ?? null;
      const targetSessionId =
        requestedSessionId?.trim() || selectedStream?.sessionId?.trim() || streamSessionId;
      if (selectedStream) {
        if (openRegisteredDeviceStream(selectedStream, stableSessionLaunchEmployeeId)) return;
        const openAudit = () => {
          if (streamTileOpenRequest.current !== request) return;
          setStreamAudit({
            stream: selectedStream,
            sessionId: targetSessionId,
            deviceId: selectedLiveStreamDeviceId,
          });
        };
        if (isAppLikeLiveStream(selectedStream) || isBrowserLikeLiveStream(selectedStream)) {
          void openStreamAuditTarget({
            stream: selectedStream,
            employeeId: stableSessionLaunchEmployeeId,
            sessionId: targetSessionId,
            deviceId: selectedLiveStreamDeviceId,
            onFocused: () => {
              if (streamTileOpenRequest.current !== request) return;
              const desktop = desktopStreamForTarget(selectedStream, desktopLiveStream);
              if (openNativeMobileDesktop(desktop)) return;
              selectMountedDesktop({
                stream: desktop,
                sessionId: targetSessionId,
                employeeId: selectedStream.employeeId || stableSessionLaunchEmployeeId,
                deviceId: selectedLiveStreamDeviceId,
              });
            },
            onOpenAudit: openAudit,
            onFocusError: showError,
          });
          return;
        }
        if (isDesktopLiveStream(selectedStream)) {
          if (selectedStream.targetAvailability === 'unavailable') { openAudit(); return; }
          if (openNativeMobileDesktop(selectedStream)) return;
          selectMountedDesktop({
            stream: desktopStreamForTarget(selectedStream, selectedStream),
            sessionId: targetSessionId,
            employeeId: selectedStream.employeeId || stableSessionLaunchEmployeeId,
            deviceId: selectedLiveStreamDeviceId,
          });
          return;
        }
      }
      setDesktopStageTarget(null);
      handleFocusLiveStream(targetSessionId, streamId, { requestRetry: false });
    },
    [
      desktopLiveStream,
      selectMountedDesktop,
      handleFocusLiveStream,
      liveStreams,
      selectedLiveStreamDeviceId,
      showError,
      stableSessionLaunchEmployeeId,
      streamSessionId,
      routeSessionId,
      showCompanionDesktop,
    ]
  );
  const handleOpenStreamFromStage = React.useCallback(
    (targetSessionId: string, streamId: string) => {
      handleSelectLiveStreamTile(streamId, targetSessionId);
    },
    [handleSelectLiveStreamTile]
  );
  const initialDesktopPlaceholderStream = React.useMemo<DesktopPendingStream | null>(
    () =>
      allowAutomaticDesktopPreview && !suppressLocalDesktopPreview &&
        (isDeviceScopedDesktop || isMobileEmbeddedNewChat || useLocalDesktopTransport)
        ? ({
            id: 'initial-desktop',
            displayName: 'Desktop',
            type: 'desktop',
            alias: 'desktop',
            layout: 'focused',
          } as DesktopPendingStream)
        : null,
    [allowAutomaticDesktopPreview, isMobileEmbeddedNewChat, isDeviceScopedDesktop, suppressLocalDesktopPreview, useLocalDesktopTransport]
  );
  // The new-chat desktop stage keeps its connection/loading surface at every width.
  // Compact employee previews belong to an existing conversation, not the empty stage.
  const shouldUseCompactStreamStage =
    Boolean(concreteRouteSessionId || chatPanelPending) &&
    shouldUseCompactStreamThumbnails({
      isCompactWindow: isCompactStreamViewport,
      hasExpandedLiveStream: Boolean(expandedLiveStream),
      hasLiveStream: Boolean(stableEmbeddedLiveStream),
    });
  const streamStagePrimaryStream =
    (isAppLikeLiveStream(expandedLiveStream) ? desktopLiveStream : expandedLiveStream) ??
    (shouldUseCompactStreamStage || (!allowAutomaticDesktopPreview && isDesktopLiveStream(stableEmbeddedLiveStream))
      ? null : stableEmbeddedLiveStream);
  const streamStagePrimaryConfiguredStream =
    !shouldUseCompactStreamStage && !expandedLiveStream && !streamStagePrimaryStream
      ? initialDesktopPlaceholderStream
      : null;
  const hasPrimaryStreamStageSurface = Boolean(
    streamStagePrimaryStream || streamStagePrimaryConfiguredStream
  );
  const streamStagePrimaryLaunchState = streamStagePrimaryConfiguredStream
    ? (desktopStreamStartState === 'error' ? 'error' : desktopStreamReconnecting ? 'reconnecting' : 'starting')
    : null;
  const streamStageStreams = React.useMemo(
    () =>
      expandedLiveStream
        ? [expandedLiveStream]
        : streamStagePrimaryStream
          ? [streamStagePrimaryStream]
          : [],
    [expandedLiveStream, streamStagePrimaryStream]
  );
  const streamStageAvailableStreams = React.useMemo(
    () => liveStreams.length > 1 ? liveStreams : [], [liveStreams]
  );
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
      // A chat's device thumbnail opened this device view; collapsing returns to that chat.
      if (fullscreenLiveStreamId === streamId) returnFromRegisteredDeviceStream();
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
  const fallbackHeaderDeviceId = effectiveRemoteDeviceId || `agent:${employeeId}`;
  const headerSelectorDevices = React.useMemo<RemoteHeaderDeviceOption[]>(() => {
    if (!nativeAgent && remoteHeaderDevices.length > 0) {
      return [...remoteHeaderDevices];
    }
    return [
      {
        deviceId: fallbackHeaderDeviceId,
        deviceName: nativeAgent?.name?.trim() || normalizeEmployeeDisplayName(selectedEmployee.name) || 'Current computer',
        ...(window.electronAPI?.platform === 'win32' ? {platform: 'win' as const} : window.electronAPI?.platform === 'linux' ? {platform: 'linux' as const} : window.electronAPI?.platform === 'darwin' ? {platform: 'mac' as const} : {}),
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
  const headerSelectorSelectedDeviceId = nativePeer?.deviceId ?? (nativeAgent ? fallbackHeaderDeviceId :
    routeDeviceId?.trim() || remoteHeaderSelectedDeviceId?.trim() || remoteScopeDeviceId?.trim() ||
    headerSelectorDevices[0]?.deviceId || fallbackHeaderDeviceId);
  const runtimeDeviceId = useLocalDesktopTransport ? undefined : headerSelectorSelectedDeviceId;
  const selectedEmployeeDisplayName = headerSelectorDevices
    .find(device => device.deviceId === headerSelectorSelectedDeviceId)?.deviceName?.trim() || agentDisplayName;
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
  const selectEmployeeDevice = (deviceId: string) => {
    if (onSelectRemoteHeaderDevice) {
      onSelectRemoteHeaderDevice(deviceId);
      return;
    }
    if (isProjectsPage) {
      if (deviceId === effectiveRemoteDeviceId && projectEmployeeId) return;
      window.history.pushState({ aglitRemoteRouteScope: { deviceId, employeeId: null, sessionId: null } }, '', '/projects');
      window.dispatchEvent(new Event('aglit:remote-url-changed'));
      return;
    }
    pushRemoteRoute({ deviceId, view: 'new-chat', sessionId: null, mode: 'text', employeeId: null, sessionInitEmployeeId: null });
    setCurrentView('new-chat');
  };
  const projectEmployeeSelector = <RemoteEmployeeSelector
    devices={headerSelectorDevices}
    selectedDeviceId={headerSelectorSelectedDeviceId}
    onRefreshDevices={onRefreshRemoteHeaderDevices ?? undefined}
    onSelectDevice={selectEmployeeDevice}
    onDeleteDevice={onDeleteRemoteHeaderDevice ?? undefined}
    devicePreviewSrcs={devicePreviewSrcs}
    onOpenAgentSettings={target => openAgentConfigForTarget({
      employeeId: target.employeeId,
      agentName: target.agentName,
      onDeleteEmployee: target.onDeleteEmployee,
      device: useLocalDesktopTransport && target.device?.deviceId === headerSelectorSelectedDeviceId ? undefined : target.device,
    })}
  />;
  React.useEffect(() => {
    if (isProjectsPage && !effectiveRemoteDeviceId && headerSelectorSelectedDeviceId) {
      onSelectRemoteHeaderDevice?.(headerSelectorSelectedDeviceId);
    }
  }, [isProjectsPage, effectiveRemoteDeviceId, headerSelectorSelectedDeviceId, onSelectRemoteHeaderDevice]);
  const newChatHref = React.useMemo(() => {
    if (typeof window === 'undefined') {
      return '#';
    }
    const url = new URL(window.location.href);
    const deviceId = nativeAgent ? '' : effectiveRemoteDeviceId || '';
    if (nativeAgent) {
      url.pathname = '/';
    } else if (deviceId) {
      const destination = new URL(buildRemoteAccessViewPath(deviceId, {
        page: 'new-chat',
        sessionId: null,
      }), url.origin);
      url.pathname = destination.pathname;
      url.searchParams.delete('deviceId');
      url.searchParams.delete('employeeId');
      destination.searchParams.forEach((value, key) => url.searchParams.set(key, value));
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
  }, [nativeAgent, effectiveRemoteDeviceId, remoteHeaderSelectedDeviceId, remoteScopeDeviceId, routeDeviceId]);
  const taskChatReturn = useTaskChatReturnStore(state => state.context);
  const activeConversationEmployeeId = useSessionConversationStore(state =>
    activeRouteSessionId
      ? effectiveRemoteDeviceId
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
  const tasksHref = taskReturnScope && !nativeAgent
    ? buildRemoteAccessViewPath(taskReturnScope.deviceId, { page: 'tasks' })
    : REMOTE_ROUTE_PATTERNS.tasks;
  const openChatViewForSession = React.useCallback(
    (
      sessionId?: string,
      options?: { mode?: 'text' | 'voice'; forceInApp?: boolean; employeeId?: string; deviceId?: string; fullScreen?: boolean }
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
      // Global pages such as /projects carry no route device; use the same
      // team selection Tasks uses so the chat opens instead of no-oping.
      const navigationDeviceId = options?.deviceId || effectiveRemoteDeviceId || taskRouteDeviceId || null;
      if (trimmedSessionId) {
        if (shouldUseRemoteRoute && navigationDeviceId) {
          if ((isMobileEmbeddedNewChat || options?.fullScreen) && mode === 'text') {
            // The mobile chat has its own desktop button. Copying and serializing
            // the stream on every text launch blocks the first transcript frame.
            if (readPreferredRemoteChatSurface(trimmedSessionId) === 'desktop') {
              setPreferredRemoteChatSurface(trimmedSessionId, null);
            }
          } else if (desktopLiveStream?.streamId && (!options?.deviceId || options.deviceId === effectiveRemoteDeviceId)) {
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
            deviceId: navigationDeviceId,
            fullScreen: options?.fullScreen,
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
          deviceId: options?.deviceId ?? (useLocalDesktopTransport ? null : effectiveRemoteDeviceId),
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
      taskRouteDeviceId,
      isCompactStreamViewport,
      isMobileEmbeddedNewChat,
      pushRemoteRoute,
      setCurrentView,
    ]
  );
  const resolveLaunchedAgentName = React.useCallback(
    (launchEmployeeId: string): string => {
      const normalizedEmployeeId = launchEmployeeId.trim();
      const resolvedAgent =
        availableEmployees.find(candidate => candidate.id === normalizedEmployeeId) ??
        agents.find(candidate => candidate.id === normalizedEmployeeId);
      return (
        (normalizedEmployeeId === employeeId ? selectedEmployeeDisplayName.trim() : '') ||
        resolvedAgent?.name?.trim() ||
        'Assistant'
      );
    },
    [employeeId, agents, selectedEmployeeDisplayName, availableEmployees]
  );
  const handleRecentConversationClick = React.useCallback(
    (summary: P1ChatConversationSummary) => {
      const sessionId = summary.id?.trim();
      if (!sessionId) {
        return;
      }
      setChatsDrawerOpen(false);
      const resolvedEmployeeId = summary.employeeId?.trim();
      const recentDeviceId = summary.sessionContext?.deviceId?.trim()
        || (useLocalDesktopTransport ? effectiveRemoteDeviceId : null);
      if (!resolvedEmployeeId || (!recentDeviceId && isRemoteScopedPage)) {
        showError('This chat is missing its original employee or computer.');
        return;
      }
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
    [effectiveRemoteDeviceId, isRemoteScopedPage, setCurrentView, showError, useLocalDesktopTransport]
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
      // The mobile vault can confirm its current scoped key without an extra
      // auth/session round trip. Chat initialization still uses the signed,
      // encrypted runtime request and its normal credential repair.
      if (deviceId && isRemoteAccessAuthReady()) {
        const hasEncryptionKey = await runtimeAPI.hasSecurityEncryptionKey().catch(() => false);
        if (getRemoteDeviceId() !== deviceId) {
          throw new Error('The selected computer changed. Please send your message again.');
        }
        if (
          hasEncryptionKey &&
          isRemoteAccessAuthReady() &&
          getRemoteSessionToken()?.trim() === existingSessionToken &&
          getRemoteSessionId()?.trim() === existingSessionId &&
          hasMobileRemoteAuthMaterial(deviceId)
        ) {
          return;
        }
      }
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
      // Let the signed, encrypted initSession request validate the existing
      // binding and repair rejected credentials. A separate session probe can
      // fail transiently and block the send before that request is attempted.
      console.log('[NewChatPage] ensureRemoteScopedSession:reuse', {
        authReady: isRemoteAccessAuthReady(),
        hasSessionToken: existingSessionToken.length > 0,
        hasSessionId: existingSessionId.length > 0,
        hasSigningKey: existingSigningKey,
        hasEncryptionKey: existingEncryptionKey,
      });
      return;
    }

    // The session is bound to one computer. Without it the request would reach
    // whichever computer was used last, and its answer could never be committed.
    if (!deviceId) {
      throw new Error('Failed to establish remote session.');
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
    // Bootstrap already verified and installed the endpoint credentials. A second
    // read is redundant; initSession must still pass signed, encrypted admission.
    const payload = result?.payload;
    const authenticatedEmail =
      typeof payload?.authenticatedEmail === 'string' ? payload.authenticatedEmail.trim() : '';
    console.log('[NewChatPage] ensureRemoteScopedSession:authenticate:done', {
      deviceId: deviceId ?? null,
    });

    if (authenticatedEmail) {
      setRemoteUserEmail(authenticatedEmail);
    }
  }, [effectiveRemoteDeviceId]);

  const createSession = React.useCallback(
    async (options?: {
      autoApproveTools?: boolean;
      prepareVoice?: boolean;
      provider?: 'codex' | 'claude' | 'gemini';
      focus?: boolean;
      skipProjectDirectory?: boolean;
    }): Promise<string> => {
      writeDevNewChatDebug({
        stage: 'createSessionStart',
        options: options ?? null,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      if (isRemoteScopedLocation() && !isPrivateNativeRuntimeView()) {
        if (options?.prepareVoice) reportDevVoice('new-chat-auth-check');
        await ensureRemoteScopedSession();
        if (options?.prepareVoice) reportDevVoice('new-chat-auth-ready');
      }
      const resolvedAutoApproveTools =
        typeof options?.autoApproveTools === 'boolean' ? options.autoApproveTools : false;
      const resolvedInitEmployeeId = installedLaunchEmployeeId || sessionLaunchEmployeeId;
      const workingDirectory = options?.skipProjectDirectory ? null : selectedProjectDirectory;
      if (
        !resolvedInitEmployeeId ||
        (resolvedInitEmployeeId === ROOT_EMPLOYEE_ID && !endpointRootAssistantReady)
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
        ...(isRemoteScopedLocation() && !isPrivateNativeRuntimeView() && typeof window !== 'undefined'
          ? { squadTeamId: new URLSearchParams(window.location.search).get('squadTeamId') ?? undefined }
          : {}),
        userInitiated: true as const,
        autoApproveTools: resolvedAutoApproveTools,
        ...(options?.prepareVoice ? { prepareVoice: true } : {}),
        ...(workingDirectory ? { workingDirectory } : {}),
        // Presentation belongs to the caller; initialization must not open a full-screen chat.
        focus: options?.focus ?? false,
        ...(options?.provider ? { provider: options.provider } : {}),
      };
      if (options?.prepareVoice) reportDevVoice('new-chat-init-request');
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
      createdSessionDirectoriesRef.current[normalizedSessionId] = workingDirectory;
      const resolvedSessionEmployeeId = normalizeSessionEmployeeId(result.employeeId) ?? resolvedInitEmployeeId;
      if (resolvedSessionEmployeeId) {
        createdSessionEmployeeIdsRef.current[normalizedSessionId] = resolvedSessionEmployeeId;
      }
      return normalizedSessionId;
    },
    [
      ensureRemoteScopedSession,
      endpointRootAssistantReady,
        selectedEmployee,
      selectedProjectDirectory,
      sessionLaunchEmployeeId,
      installedLaunchEmployeeId,
      writeDevNewChatDebug,
    ]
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
    if (suppressLocalDesktopPreview) return;
    const privateRuntime = isPrivateNativeRuntimeView();
    const shouldAutostartDesktopStream =
      privateRuntime ||
      isDeviceScopedDesktop ||
      (isElectronDesktopContext() && !isElectronDefaultStreamOnlySession(streamOnlySessionId));
    const autostartEmployeeId = isDeviceScopedDesktop ? deviceDesktopEmployeeId : sessionLaunchEmployeeId || employeeId;
    if (
      !canStartDesktopStream ||
      !vmDisplayVisible ||
      !allowAutomaticDesktopPreview ||
      !shouldAutostartDesktopStream ||
      (!isDeviceScopedDesktop && concreteRouteSessionId) ||
      !autostartEmployeeId ||
      !remoteScopedChatAgentReady ||
      (isRemoteScopedRoute && (!remoteScopedAgentReady || !remoteScopedDesktopStreamAuthReady))
    ) {
      return;
    }
    const autostartDeviceId = useLocalDesktopTransport ? '' : effectiveRemoteDeviceId || '';
    const autostartKey = [
      autostartEmployeeId,
      autostartDeviceId || 'device',
      isDeviceScopedDesktop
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
    if (desktopStreamStartPromiseRef.current) {
      desktopAutostartWaitingRef.current = true;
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

    let rerunAfterSettle = false;
    const startPromise = (async (): Promise<DesktopStreamStartResult | null> => {
      setDesktopStreamStartState(current => (current === 'error' ? current : 'starting'));
      try {
        // Remote desktop transport is independent of chat creation. A failed
        // draft chat must never replace or disable the authorized stream input
        // scope while the visual stream remains connected.
        const sessionId = isDeviceScopedDesktop
          ? streamOnlySessionId
          : (concreteRouteSessionId ?? streamOnlySessionId);
        if (!sessionId) {
          if (!sessionId) {
            desktopStreamAutostartSessionRef.current = null;
          }
          return null;
        }
        const targetEmployeeId = isDeviceScopedDesktop
          ? deviceDesktopEmployeeId
          : getCreatedSessionEmployeeId(sessionId, sessionLaunchEmployeeId || employeeId) ||
            routeChatEmployeeId ||
            sessionLaunchEmployeeId ||
            employeeId;
        if (!targetEmployeeId) return null;
        markOptimisticRemoteSessionActive(sessionId, targetEmployeeId, agentDisplayName);
        const desktopStreamLabel = 'Desktop';
        const desktopStreamAlias = 'desktop';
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
        // The verified web route has already passed device bootstrap. Start the
        // authorized capture request without another preflight; embedded clients
        // can enter this path with only native bridge credentials.
        if (isRemoteScopedLocation() &&
            (!isRemoteScopedRoute || !remoteRuntimeAuthReady || detectMobileEmbed())) {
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
              reason: 'Autostart new chat desktop stream from Console',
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
          throw new Error(errorMessage);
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
          reason: 'Persist desktop live stream metadata from Console',
        });
        setPreservedStreamSessionId(sessionId);
        desktopAutostartFailureCountsRef.current.delete(autostartKey);
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, streamId));
        desktopStreamStartFailuresRef.current = 0;
        desktopStreamScopeRestartsRef.current = 0;
        setDesktopStreamReconnecting(false);
        setDesktopStreamStartState('ready');
        setDesktopStreamStartMessage(null);
        return { sessionId, streamId };
      } catch (error) {
        rerunAfterSettle = true;
        const failureKind = noteDesktopStreamStartFailure(error, {
          deviceId: autostartDeviceId || null,
          employeeId: autostartEmployeeId,
          sessionId: streamOnlySessionId,
        });
        if (failureKind === 'scope-changed') {
          // The device or account changed while the request was in flight. Drop this
          // attempt: no error, no backoff. The re-run below starts the current selection.
          if (desktopStreamAutostartSessionRef.current === autostartKey) {
            desktopStreamAutostartSessionRef.current = null;
          }
          return null;
        }
        console.warn('[NewChatPage] Failed to autostart desktop stream:', error);
        scheduleFailureRetry();
        return null;
      }
    })();
    desktopStreamStartPromiseRef.current = startPromise;
    void startPromise.finally(() => {
      releaseDesktopAutostartLease(autostartLeaseKey, autostartLeaseOwnerId);
      if (desktopStreamStartPromiseRef.current === startPromise) {
        desktopStreamStartPromiseRef.current = null;
      }
      // Re-run this effect once the attempt has settled. The same target stays guarded
      // until its retry timer fires; a selection that changed meanwhile starts at once.
      if (rerunAfterSettle || desktopAutostartWaitingRef.current) {
        desktopAutostartWaitingRef.current = false;
        setDesktopAutostartLeaseRetryVersion(version => version + 1);
      }
    });
  }, [
    activeRouteSessionId,
    employeeId,
    agentDisplayName,

    desktopAutostartLeaseRetryVersion,
    suppressLocalDesktopPreview,
    deviceDesktopEmployeeId,
    desktopLiveStream?.status,
    desktopLiveStream?.streamId,
    ensureDraftSession,
    ensureRemoteScopedSession,
    getCreatedSessionEmployeeId,
    isElectronDefaultStreamOnlySession,
    allowAutomaticDesktopPreview,
    canStartDesktopStream,
    isDeviceScopedDesktop,
    isRemoteScopedRoute,
    remoteScopedChatAgentReady,
    remoteScopedAgentReady,
    remoteScopedDesktopStreamAuthReady,
    remoteRuntimeAuthReady,
    nativeAgent,
    useLocalDesktopTransport,
    effectiveRemoteDeviceId,
    routeChatEmployeeId,
    selectedEmployee.id,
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
      const preferredDesktopSignalingSessionId = isDeviceScopedDesktop ? streamOnlySessionId : null;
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
      if (!sessionId || !(isDeviceScopedDesktop ? deviceDesktopEmployeeId : employeeId)) {
        if (!shouldSuppressErrorToast) {
          showError('Unable to start the desktop stream.');
        }
        return null;
      }
      const targetEmployeeId = isDeviceScopedDesktop
        ? deviceDesktopEmployeeId
        : getCreatedSessionEmployeeId(sessionId, sessionLaunchEmployeeId || employeeId) ||
          routeChatEmployeeId ||
          sessionLaunchEmployeeId ||
          employeeId;
      if (!targetEmployeeId) return null;
      const deviceId = useLocalDesktopTransport ? null : effectiveRemoteDeviceId;
      const shouldUseAutostartLease =
        shouldSuppressErrorToast && (!concreteRouteSessionId || isDeviceScopedDesktop);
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
        setDesktopStreamStartState(current => (current === 'error' ? current : 'starting'));
        const optimisticStreamId = 'display-1';
        const desktopStreamLabel = 'Desktop';
        const desktopStreamAlias = 'desktop';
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
              reason: 'Open desktop stream from focused stream action rail from Console',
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
          reason: 'Persist desktop live stream metadata from Console',
        });
        setPreservedStreamSessionId(sessionId);
        requestWebRtcRetryForStream(getWebRtcLiveStreamKey(sessionId, streamId));
        desktopStreamStartFailuresRef.current = 0;
        desktopStreamScopeRestartsRef.current = 0;
        setDesktopStreamReconnecting(false);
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
        const failureKind = noteDesktopStreamStartFailure(error, {
          deviceId: effectiveRemoteDeviceId ?? null,
          sessionId: streamOnlySessionId,
        });
        // Hand recovery to the background autostart: at once when only the selection
        // changed, otherwise after the first backoff step.
        window.setTimeout(
          () => setDesktopAutostartLeaseRetryVersion(version => version + 1),
          failureKind === 'scope-changed' ? 0 : DESKTOP_AUTOSTART_FAILURE_RETRY_DELAYS_MS[0]
        );
        if (failureKind !== 'scope-changed' && !shouldSuppressErrorToast) {
          showError(
            error instanceof Error && error.message
              ? error.message
              : 'Unable to start the desktop stream.'
          );
        }
        return null;
      } finally {
        if (autostartLeaseKey) {
          releaseDesktopAutostartLease(autostartLeaseKey, autostartLeaseOwnerId);
        }
        if (desktopStreamStartPromiseRef.current === startPromise) {
          desktopStreamStartPromiseRef.current = null;
        }
        if (desktopAutostartWaitingRef.current) {
          desktopAutostartWaitingRef.current = false;
          setDesktopAutostartLeaseRetryVersion(version => version + 1);
        }
      }
    },
    [
      activeRouteSessionId,
      employeeId,
      concreteRouteSessionId,
        desktopLiveStream,
      deviceDesktopEmployeeId,
      draftSessionId,
      ensureDraftSession,
      forceHydrateLiveStreams,
      getCreatedSessionEmployeeId,
        preservedStreamSessionId,
      useLocalDesktopTransport,
      effectiveRemoteDeviceId,
      isDeviceScopedDesktop,
      isRemoteScopedRoute,
      routeChatEmployeeId,
      selectedEmployee.id,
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
      !canStartDesktopStream ||
      !vmDisplayVisible ||
      !allowAutomaticDesktopPreview ||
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
    allowAutomaticDesktopPreview,
    canStartDesktopStream,
    isRemoteScopedRoute,
    remoteHeaderSelectedDeviceId,
    remoteScopeDeviceId,
    remoteScopedAgentReady,
    remoteScopedDesktopStreamAuthReady,
    routeDeviceId,
    selectedEmployee.id,
    streamOnlySessionId,
    vmDisplayVisible,
  ]);

  const mobileDesktopPlaceholderRetryKeyRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (
      !canStartDesktopStream ||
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
    embeddedLiveStream?.streamId,
    handleFocusedDesktopAction,
    canStartDesktopStream,
    isRemoteScopedRoute,
    remoteHeaderSelectedDeviceId,
    remoteScopeDeviceId,
    remoteScopedAgentReady,
    routeDeviceId,
    selectedEmployee.id,
    streamOnlySessionId,
    streamStagePrimaryConfiguredStream,
  ]);

  const refreshQueuedMessages = React.useCallback(
    async (sessionIdOverride?: string | null) => {
      const activeSessionId = sessionIdOverride ?? todoSessionId;
      const scope = JSON.stringify([employeeId, effectiveRemoteDeviceId, activeSessionId]);
      const refresh = todoRefreshRef.current;
      if (!activeSessionId || refresh.scope !== scope) return;
      const requestId = ++refresh.requestId;

      try {
        const result = await p1_todoTools.todo({ action: 'view' }, 'Load session todos from Console', {
          employeeId,
          sessionId: activeSessionId,
          source: 'user',
          userInitiated: true,
          persistExecution: false,
        });
        if (todoRefreshRef.current !== refresh || refresh.requestId !== requestId) return;
        if (!result.success || !result.data) return;
        const { todos, items } = result.data as { todos?: unknown; items?: unknown };
        const rawTodos = Array.isArray(todos) ? todos : items;
        if (!Array.isArray(rawTodos)) return;
        setTodoSnapshot({ scope, items: normalizeTodos(rawTodos) });
      } catch (error) {
        console.error('[NewChatPage] Failed to refresh todos:', error);
      }
    },
    [effectiveRemoteDeviceId, employeeId, todoSessionId]
  );

  React.useEffect(() => {
    setDraftSessionId(null);
    draftSessionPromiseRef.current = null;
  }, [legacyComposerDraftStorageKey, selectedEmployee.id]);

  React.useEffect(() => {
    if (!todoSessionId) {
      return;
    }
    void refreshQueuedMessages(todoSessionId);
  }, [refreshQueuedMessages, todoSessionId]);


  const openProjectOncallChat = async (path: string) => {
    if (!isProjectsSurface || !projectEmployeeId || !registeredProjectId || path !== selectedProjectDirectory ||
      (isRemoteScopedRoute && (!remoteScopeAuthReady || !projectDeviceId || projectDeviceId !== remoteScopeDeviceId))) {
      throw new Error('The project checkout is no longer available on this computer. Reopen the project and try again.');
    }
    const scope = useRemoteScopeStore.getState().cacheEpoch;
    const isCurrent = () => projectTargetKeyRef.current === projectTargetKey && useRemoteScopeStore.getState().cacheEpoch === scope;
    const checkTarget = () => {
      if (!isCurrent()) {
        throw new Error('The chat target changed. No request was sent.');
      }
    };
    let source = registeredProjectSource;
    if (!source) {
      // Older enrolled devices omit the original project target from the picker.
      const catalog = await runtimeAPI.requestEndpoint(RuntimeApiEndpoint.GET_ACCOUNT_FOLDER_CATALOG, {
        input: {}, cache: 'no-store', signal: AbortSignal.timeout(15000),
      });
      source = (catalog as RuntimeApi.AccountFolderCatalog).groups.find(group => group.id === registeredProjectId && group.enabled && !group.deleted)?.source;
    }
    if (!source) throw new Error('The original project folder is unavailable. No request was sent.');
    const employeeId = source.employee_id;
    const deviceId = source.device_id;
    const checkoutDeviceId = projectDeviceId ?? await readNativeLocalDeviceId();
    checkTarget();
    const result = await runtimeAPI.initSession({ employeeId, deviceId, projectOncallId: registeredProjectId,
      userInitiated: true, autoApproveTools: false, focus: false });
    checkTarget();
    if (!result.success || !result.sessionId || result.employeeId !== employeeId || !result.workingDirectory) {
      throw new Error(result.error || 'Could not open the Oncall chat on the original project computer.');
    }
    if (result.created) {
      void p1_chatTools.chat({ action: 'rename', session_id: result.sessionId, employee_id: employeeId, title: ASK_ONCALL_TITLE },
        'Name the project chat', { employeeId, deviceId,
          userInitiated: true, source: 'user', userHidden: true, persistExecution: false })
        .then(renamed => { if (!renamed.success) showError(renamed.error || 'Couldn’t name the project chat.'); })
        .catch(error => showError(error instanceof Error ? error.message : 'Couldn’t name the project chat.'));
    }
    return { sessionId: result.sessionId, employeeId, deviceId, checkoutDeviceId, checkTarget, isCurrent };
  };
  const projectCheckoutPrompt = (path: string, checkoutDeviceId: string | null | undefined, message: string) => {
    if (!checkoutDeviceId || !projectEmployeeId) throw new Error('The selected checkout computer is unavailable. No request was sent.');
    return `This request applies only to the checkout at ${JSON.stringify(path)} on device ${checkoutDeviceId} (employee ${projectEmployeeId}). If it is on a different computer, use only authorized tools for that exact device or report that you cannot access it. Do not substitute any other checkout.\n\n${message}`;
  };
  const startProjectChat: StartReviewChat = async (path, message, onStarted, view = 'chat') => {
    const { sessionId, employeeId, deviceId, checkoutDeviceId, checkTarget, isCurrent } = await openProjectOncallChat(path);
    const requestId = crypto.randomUUID();
    const prompt = projectCheckoutPrompt(path, checkoutDeviceId, message);
    checkTarget();
    const result = await runtimeAPI.sendMessage(`${prompt}\n\nDo not reuse approvals or confirmations from earlier requests for this action.\n\nProject action request: ${requestId}`, employeeId, sessionId, {
      deviceId,
      clientMessageId: requestId,
    });
    if (!result.success) throw new Error('The Oncall chat did not take the request.');
    if (!isCurrent()) return;
    onStarted?.({ sessionId, requestId, employeeId, deviceId });
    if (view === 'beside-projects') {
      keepProjectsBesideChat(sessionId);
      openChatViewForSession(sessionId, { mode: 'text', employeeId, deviceId, fullScreen: true });
    } else if (view === 'chat') openChatViewForSession(sessionId, { mode: 'text', employeeId, deviceId });
  };
  const startLocalCommitChat = async (path: string) => {
    const message = [
      'Commit the uncommitted changes in this project as separate, focused commits and push the integration branch.',
      'Read the repository instructions and resolve the configured base and integration branches from .aglit/dev-swarm.json (or the repository defaults). Verify the current checkout and branch before editing. If the tree is clean, the branch differs, or ownership of changes is unclear, stop and explain rather than switching branches or staging unrelated work.',
      'Use a Conventional Commit subject for every commit. After a blank line, add `Guide: stable-key | Feature or fix`, an overview, and `* path/to/file` with an indented summary for every changed repository-relative path. Use the new path for a rename. Reuse the key for the same feature and use a different key for unrelated changes.',
      'For each feature you contribute, attach a genuine screenshot, recording, audio, or other relevant artifact from the exact feature revision using the project Review evidence workflow. If no evidence is available, say so and put reliable reproduction steps in the Guide overview.',
      'Validate the exact staged paths and commit messages. Preserve concurrent work, never force-push or rewrite published history, and stop on a non-fast-forward push. If the branch already had unpublished commits before this request, keep the new commits local and report that pushing would also publish earlier work. Report the commit hashes and Guide coverage.',
    ].join('\n\n');
    await startProjectChat(path, message);
  };
  // Opens the project chat with a request in the composer, ready to edit and send.
  const keepProjectsBesideChat = (sessionId: string) => setCompanionPage(sessionId, 'projects',
    isProjectsPage ? new URLSearchParams(window.location.search).get('view') : companionProjectView);
  const openPrefilledProjectChat = async (path: string, message: string) => {
    const { sessionId, employeeId, deviceId, checkoutDeviceId, checkTarget } = await openProjectOncallChat(path);
    checkTarget();
    seedChatComposerDraft(sessionId, employeeId, deviceId, projectCheckoutPrompt(path, checkoutDeviceId, message));
    keepProjectsBesideChat(sessionId);
    openChatViewForSession(sessionId, { mode: 'text', employeeId, deviceId, fullScreen: true });
  };
  const handleSubmit = React.useCallback(
    async (draftOverride?: string) => {
      const effectiveDraft = typeof draftOverride === 'string' ? draftOverride : draft;
      const queuedDraftMessageCount = concreteRouteSessionId ? 0 : queuedMessages.length;
      const hasLaunchContent =
        effectiveDraft.trim().length > 0 ||
        pendingAttachments.length > 0 ||
        queuedDraftMessageCount > 0;
      writeDevNewChatDebug({
        stage: 'handleSubmitStart',
        hasLaunchContent,
        draftLength: effectiveDraft.trim().length,
        attachmentCount: pendingAttachments.length,
        queuedMessageCount: queuedDraftMessageCount,

        employeeId,
        draftSessionId,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      console.log('[NewChatPage] handleSubmit:start', {
        hasLaunchContent,
        draftLength: effectiveDraft.trim().length,
        attachmentCount: pendingAttachments.length,
        queuedMessageCount: queuedDraftMessageCount,

        employeeId,
        draftSessionId,
        chatContext: runtimeAPI.getContext(),
        remoteScoped: isRemoteScopedLocation(),
      });
      if (!hasLaunchContent) {
        return;
      }

      const restoreSubmittedDraft = () => {
        if (!effectiveDraft || useWebChatDockStore.getState().accountScopeKey !== submissionAccount) {
          return;
        }
        setDraft(currentDraft => (currentDraft.length === 0 ? effectiveDraft : currentDraft));
      };


        const submissionScope = {
          account: useWebChatDockStore.getState().accountScopeKey,
          workspace: selectedEmployee.id,
          deviceId: effectiveRemoteDeviceId ?? null,
          authEpoch: useRemoteScopeStore.getState().cacheEpoch,
        };
        const submittedPreview: SubmissionPreview = {
          message: effectiveDraft.trim(),
          windowed: false,
          agentName: agentDisplayName,
          attachmentNames: pendingAttachments.map(
            attachment => attachment.name || attachment.file.name
          ),
          // The composer revokes its own preview URLs when it clears; the timeline keeps these.
          attachments: buildSubmissionPreviewAttachments(pendingAttachments),
        };
        if (!beginSubmission(submittedPreview)) {
          revokeSubmissionPreviewAttachments(submittedPreview);
          return;
        }
        const chatTiming = startChatTiming();
        let measuredSessionId: string | undefined;
        const submittedDraftRevision = mobileDraftScopeRef.current.revision;
        setLaunchingText(true);
        let launchHandedOff = false;
        try {
          // The computer refuses a message without text, after it has acknowledged it.
          const trimmedDraft = resolveChatSendText(effectiveDraft, pendingAttachments.length > 0);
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
            queuedMessageCount: queuedDraftMessageCount,
          });
          const launchEmployeeId =
            getCreatedSessionEmployeeId(
              resolvedSessionId,
              installedLaunchEmployeeId || sessionLaunchEmployeeId || primaryAssistantId
            ) ||
            installedLaunchEmployeeId ||
            sessionLaunchEmployeeId ||
            primaryAssistantId;
          if (!launchEmployeeId || (launchEmployeeId === ROOT_EMPLOYEE_ID && !endpointRootAssistantReady)) {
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
            measuredSessionId = resolvedSessionId;
            bindChatTiming(resolvedSessionId, chatTiming);
            dispatch = queuePendingRemoteNewChatLaunch({
              sessionId: resolvedSessionId,
              employeeId: launchEmployeeId,
              agentName: resolveLaunchedAgentName(launchEmployeeId),
              deviceId: effectiveRemoteDeviceId,
              message: trimmedDraft,
              attachments: initialAttachments,
              projectId: projectIdToRemember,
              projectAccount: submissionScope.account,
            });
            // Dispatch synchronously saves its own payload for failed-send retries.
            // Consume only this submission before navigation exposes a new composer;
            // a retry acknowledgement may arrive after this page has unmounted.
            launchHandedOff = handoffNewChatAttachments(
              resolvedSessionId,
              composerAttachmentKey,
              pendingAttachments
            );
          }
          if (useWebChatDockStore.getState().accountScopeKey === submissionScope.account &&
              mobileDraftScopeRef.current.revision === submittedDraftRevision &&
              mobileDraftScopeRef.current.value === effectiveDraft) {
            handleDraftChange('');
          }
          setDraftSessionId(null);
          retainSubmissionHandoff(
            { ...submissionScope, sessionId: resolvedSessionId, employeeId: launchEmployeeId },
            { ...submittedPreview, windowed: undefined }
          );
          openChatViewForSession(resolvedSessionId, {
            mode: 'text', employeeId: launchEmployeeId, fullScreen: true,
          });
          hideSubmission();
          await dispatch;
          console.log('[NewChatPage] handleSubmit:navigate', {
            sessionId: resolvedSessionId,
            mode: 'text',
            hasPendingInitialSend: trimmedDraft.length > 0 || (initialAttachments?.length ?? 0) > 0,
          });
        } catch (error) {
          if (isRemoteNewChatLaunchStopped(error)) chatTiming?.cancel();
          if (measuredSessionId) finishChatTiming(measuredSessionId, 'unhealthy', error);
          else chatTiming?.finish('unhealthy', undefined, error instanceof Error ? error.message : String(error));
          clearSubmissionHandoff();
          revokeSubmissionPreviewAttachments(submittedPreview);
          // The launched chat owns retries after handoff. Restoring here would
          // duplicate its text and attachments in a subsequent new chat.
          if (!launchHandedOff) restoreSubmittedDraft();
          if (isRemoteNewChatLaunchStopped(error)) return;
          console.error('[NewChatPage] Failed to launch scoped remote chat:', JSON.stringify({
            employeeId: sessionLaunchEmployeeId,
            draftLength: effectiveDraft.trim().length,
            attachmentCount: pendingAttachments.length,
            queuedMessageCount: queuedDraftMessageCount,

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
      selectedEmployee.id,
      effectiveRemoteDeviceId,
      endpointRootAssistantReady,

      sessionLaunchEmployeeId,
      installedLaunchEmployeeId,
      draft,
      handleDraftChange,
      createSession,
      selectedProjectDirectory,
      projectIdToRemember,
      ensureDraftSession,
      getCreatedSessionEmployeeId,
      employeeId,
      openChatViewForSession,
      resolveLaunchedAgentName,

      composerAttachmentKey,
      submissionAccount,
      effectiveRemoteDeviceId,
      pendingAttachments,
      primaryAssistantId,
      concreteRouteSessionId,
      queuedMessages.length,
      selectedEmployee.id,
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
    handleSubmit,
    selectedEmployee.id,
  ]);

  const handleStartVoice = React.useCallback(
    async (transcript: string) => {
        const mobileLaunch = composerVoiceAvailable ? getMobileVoiceLaunchScope(sessionLaunchEmployeeId) : undefined;
        const launchUrl = mobileLaunch ? window.location.href : undefined;
        setLaunchingVoice(true);
        try {
          reportDevVoice('new-chat-tap', { nativeLaunch: Boolean(mobileLaunch) });
          void loadRemoteChatPage().catch(() => {});
          const voiceSessionId = await createSession({ prepareVoice: Boolean(mobileLaunch) });
          if (!voiceSessionId) return;
          reportDevVoice('new-chat-session-ready');
          const voiceEmployeeId =
            getCreatedSessionEmployeeId(voiceSessionId, sessionLaunchEmployeeId || employeeId) || employeeId;
          if (mobileLaunch?.employeeId === voiceEmployeeId && window.location.href === launchUrl) {
            rememberMobileVoiceLaunch(mobileLaunch, voiceSessionId, currentVoiceSettings ?? undefined, agentDisplayName);
          }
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
              projectId: projectIdToRemember,
              projectAccount: submissionAccount,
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
      composerVoiceAvailable,
      currentVoiceSettings,
      getCreatedSessionEmployeeId,
      sessionLaunchEmployeeId,
      showError,
        selectedEmployee.id,
      openChatViewForSession,
      effectiveRemoteDeviceId,
      projectIdToRemember,
      submissionAccount,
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
      if (!todoSessionId) return;
      const refresh = todoRefreshRef.current;
      const requestAtStart = refresh.requestId;
      try {
        const confirmed = await cancelSessionTodo(todoId, {
          deviceId: effectiveRemoteDeviceId ?? undefined,
          employeeId,
          sessionId: todoSessionId,
        });
        if (todoRefreshRef.current !== refresh) return;
        if (!confirmed) {
          await refreshQueuedMessages(todoSessionId);
          return;
        }

        // A read started before this write can still contain the open todo.
        const needsReconciliation = refresh.requestId !== requestAtStart;
        refresh.requestId++;
        setTodoSnapshot(snapshot => {
          if (snapshot?.scope !== refresh.scope) return snapshot;
          const items = applyConfirmedTodoCancellation(snapshot.items, todoId);
          return items === snapshot.items ? snapshot : { ...snapshot, items };
        });
        if (needsReconciliation) void refreshQueuedMessages(todoSessionId);
      } catch (error) {
        console.error('[NewChatPage] Failed to cancel todo:', error);
        showError('Failed to cancel task.');
      }
    },
    [effectiveRemoteDeviceId, employeeId, refreshQueuedMessages, showError, todoSessionId]
  );

  const handleMarkTodoDone = React.useCallback(
    async (todoId: string) => {
      if (!todoSessionId) return;
      try {
        const result = await p1_todoTools.todo(
          { action: 'mark_done', todoId, manualCompletion: true },
          'User marked todo complete',
          { employeeId, sessionId: todoSessionId, source: 'user', userInitiated: true }
        );
        if (!result.success) throw new Error(result.error || 'Failed to complete todo');
        await refreshQueuedMessages(todoSessionId);
      } catch (error) {
        console.error('[NewChatPage] Failed to complete todo:', error);
        showError('Failed to complete todo. Please try again.');
      }
    },
    [employeeId, refreshQueuedMessages, showError, todoSessionId]
  );

  const compactDesktopStream = React.useMemo(() => {
    if (isDesktopLiveStream(stableEmbeddedLiveStream)) return stableEmbeddedLiveStream;
    if (desktopLiveStream) return desktopLiveStream;
    const configured = initialDesktopPlaceholderStream;
    if (!configured || !streamOnlySessionId || !employeeId) return null;
    return buildDesktopPlaceholder(configured, streamOnlySessionId, employeeId, {
      status: desktopStreamStartState === 'error' ? 'error' : 'running',
    });
  }, [
    stableEmbeddedLiveStream,
    desktopLiveStream,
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
        workspace: selectedEmployee.id,
        deviceId: effectiveRemoteDeviceId ?? null,
        employeeId: activeChatEmployeeId,
        sessionId: activeChatSessionId ?? '',
        authEpoch: submissionAuthEpoch,
      })
    : null;
  const desktopMetadataSessionId =
    activeChatSessionId ?? compactDesktopStream?.sessionId;
  const chatDesktopParticipants = useAssignedStreamDevices({
    enabled: Boolean((desktopMetadataSessionId || nativeAgent) && activeChatEmployeeId),
    sessionId: desktopMetadataSessionId ?? (nativeAgent ? 'desktop' : undefined),
    employeeId: activeChatEmployeeId,
    deviceId: runtimeDeviceId,
  });
  const selectedDesktopParticipant = chatDesktopParticipants.selectedParticipant;
  const participantDesktopScope = JSON.stringify([
    activeChatSessionId,
    activeChatEmployeeId,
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
      const { type, streamId, targetSessionId, targetDeviceId } = (event as CustomEvent<{ type?: string; streamId?: string; targetSessionId?: string; targetDeviceId?: string }>).detail ?? {};
      if (event.defaultPrevented) return;
      if (targetSessionId && targetSessionId !== activeChatSessionId) return;
      if (targetDeviceId && targetDeviceId !== runtimeDeviceId) return;
      if (type === 'live_stream_thumbnail_open' && streamId) {
        event.preventDefault();
        handleSelectLiveStreamTile(streamId, activeChatSessionId);
        return;
      }
      if (type !== 'live_stream_expand' && type !== 'live_stream_focus') return;
      const current = Object.values(useLiveStreamStore.getState().streams[activeChatSessionId] ?? {});
      const terminal = current.find(stream =>
        stream.streamId === streamId && isTerminalLikeLiveStream(stream) &&
        stream.sessionId === activeChatSessionId &&
        stream.employeeId === activeChatEmployeeId);
      if (terminal) {
        event.preventDefault();
        setDesktopStageTarget(null);
        setParticipantDesktopOpenScope(null);
        setFocusedLiveStreamId(terminal.streamId);
        setFullscreenLiveStreamId(type === 'live_stream_expand' || isCompactStreamViewport ? terminal.streamId : null);
        return;
      }
      const selected = current.find(stream =>
        stream.streamId === streamId && stream.employeeId === activeChatEmployeeId);
      if (!selected) return;
      event.preventDefault();
      if (openRegisteredDeviceStream(selected, activeChatEmployeeId) || openNativeMobileDesktop(selected)) return;
      selectMountedDesktop({
        stream: desktopStreamForTarget(selected, desktopLiveStream),
        sessionId: selected.sessionId || activeChatSessionId,
        employeeId: activeChatEmployeeId,
        deviceId: runtimeDeviceId,
      }, type === 'live_stream_expand' || isCompactStreamViewport);
    };
    window.addEventListener(eventName, revealLinkedDesktop);
    return () => window.removeEventListener(eventName, revealLinkedDesktop);
  }, [
    activeChatSessionId,
    activeChatEmployeeId,
    desktopLiveStream,
    isCompactStreamViewport,
    runtimeDeviceId,
    handleSelectLiveStreamTile,
    selectMountedDesktop,
  ]);
  const participantDesktopOpen =
    Boolean(desktopStageTarget && fullscreenLiveStreamId === desktopStageTarget.stream.streamId) ||
    (participantDesktopOpenScope === participantDesktopScope && Boolean(compactDesktopStream));
  const participantBaseStream = desktopStageTarget?.stream ?? (participantDesktopOpen
    ? compactDesktopStream
    : streamStagePrimaryStream);
  const showVmStreamStage = vmDisplayVisible ||
    (employeeConnectionPending && (!activeChatSessionId || pairingRequired || Boolean(remoteBootstrapError))) ||
    Boolean(participantBaseStream && !isVisualLiveStream(participantBaseStream));
  const conversationPrefersTextOnly = shouldShowConversationTextOnly({
    hasActiveChat: Boolean(activeChatSessionId) || chatPanelPending,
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
  const focusedEmployeeDesktop = !desktopStageTarget && isDesktopLiveStream(participantBaseStream)
    ? selectedEmployeeDesktop
    : null;
  const primaryStreamDeviceId = desktopStageTarget?.deviceId ?? focusedEmployeeDesktop?.deviceId ?? headerSelectorSelectedDeviceId;
  const primaryStreamIsDemoComputer = isDemoDesktopStreamDevice({
    deviceId: primaryStreamDeviceId,
    devices: headerSelectorDevices,
    fallbackIsDemoComputer: isDemoComputer === true,
  });
  const activeDesktop = nativePeer?.deviceId ?? workspace.computers.find(computer => computer.local)?.deviceId ?? primaryStreamDeviceId;
  const [mobileDisplay, setMobileDisplay] = React.useState<{
    host: string; id: string; name: string; account: typeof submissionAccount;
  } | null>(null);
  const mobileId = mobileDisplay && mobileDisplay.account === submissionAccount && mobileDisplay.host === activeDesktop
    ? mobileDisplay.id : undefined;
  const hostStream = React.useMemo(() => {
    if (desktopStageTarget) return desktopStageTarget.stream;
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
  }, [desktopStageTarget, selectedDesktopParticipant, selectedEmployeeDesktop, participantBaseStream]);
  const participantPrimaryStream = React.useMemo(() =>
    mobileId && hostStream && isDesktopLiveStream(hostStream)
      ? { ...hostStream, registeredDeviceId: mobileId, windowName: mobileDisplay?.name ?? hostStream.windowName, frames: [], displayBounds: undefined }
      : hostStream, [hostStream, mobileId, mobileDisplay]);
  // A device-only lease carries no chat identity. Use the chat-scoped
  // WebRTC endpoint for the open conversation's own desktop, so the host
  // can authorize both peers in that conversation before relaying Voice.
  const desktopChatSessionId =
    isRemoteScopedRoute && !isAuditChatRoute && !avatarMonitorTarget &&
    activeChatSessionId && activeChatEmployeeId && isDesktopLiveStream(participantPrimaryStream) &&
    !focusedEmployeeDesktop && !desktopStageTarget &&
    (!participantPrimaryStream?.employeeId || participantPrimaryStream.employeeId === activeChatEmployeeId) &&
    (!primaryStreamDeviceId || primaryStreamDeviceId === runtimeDeviceId)
      ? activeChatSessionId
      : null;
  const embeddedLiveStreamExpanded = isSelectedStreamExpanded({
    selectedStreamId: fullscreenLiveStreamId,
    liveStreamId: desktopStageTarget?.stream.streamId ?? expandedLiveStream?.streamId,
    placeholderStreamId: compactDesktopStream?.streamId,
  });
  const fullscreenDesktopStream = [participantPrimaryStream, expandedLiveStream, compactDesktopStream].find(
    stream => stream?.streamId === fullscreenLiveStreamId && isDesktopLiveStream(stream),
  );
  const fullscreenDesktopDeviceId = fullscreenDesktopStream?.streamId === desktopStageTarget?.stream.streamId
    ? desktopStageTarget?.deviceId : undefined;
  const openChatDesktopFullscreen = React.useCallback<NonNullable<ChatDialogProps['onRequestStreamSelect']>>(owner => {
    if (owner && !isCompactStreamViewport &&
        (owner.employeeId !== activeChatEmployeeId || owner.deviceId !== runtimeDeviceId)) {
      selectMiniChatDesktop(owner);
      return;
    }
    if (!compactDesktopStream) return;
    if (!owner && openNativeMobileDesktop(compactDesktopStream)) return;
    const otherDevice = owner && owner.deviceId !== runtimeDeviceId;
    selectMountedDesktop({
      stream: {
        ...compactDesktopStream,
        employeeId: owner?.employeeId || activeChatEmployeeId,
        sessionId: owner ? buildRemoteDesktopStreamSessionId({ deviceId: owner.deviceId, remoteScoped: true }) : compactDesktopStream.sessionId,
        ...(otherDevice ? { frames: [], displayBounds: undefined } : {}),
      },
      sessionId: owner ? buildRemoteDesktopStreamSessionId({ deviceId: owner.deviceId, remoteScoped: true }) : compactDesktopStream.sessionId || null,
      employeeId: owner?.employeeId || activeChatEmployeeId,
      deviceId: owner?.deviceId || runtimeDeviceId,
    });
  }, [compactDesktopStream, runtimeDeviceId, activeChatEmployeeId, selectMountedDesktop, isCompactStreamViewport]);
  // Expand the desktop this page is already streaming, without a route change
  // that would reconnect it (e.g. after a provider sign-in opens on that device).
  React.useEffect(() => {
    const expand = (event: Event) => {
      const target = (event as CustomEvent<{ employeeId?: string; deviceId?: string }>).detail;
      if (!compactDesktopStream || target?.employeeId !== activeChatEmployeeId ||
          (target.deviceId && target.deviceId !== runtimeDeviceId)) return;
      event.preventDefault();
      if (openNativeMobileDesktop(compactDesktopStream)) return;
      setParticipantDesktopOpenScope(participantDesktopScope);
      setFocusedLiveStreamId(compactDesktopStream.streamId);
      setFullscreenLiveStreamId(compactDesktopStream.streamId);
    };
    window.addEventListener(EXPAND_DEVICE_DESKTOP_EVENT, expand);
    return () => window.removeEventListener(EXPAND_DEVICE_DESKTOP_EVENT, expand);
  }, [compactDesktopStream, activeChatEmployeeId, runtimeDeviceId, participantDesktopScope]);
  React.useEffect(() => {
    if (!isChatPageActive) return;
    const deviceScope = { employeeId: activeChatEmployeeId, deviceId: runtimeDeviceId };
    const launchScope = JSON.stringify([window.location.pathname, routeSessionId, activeChatEmployeeId, runtimeDeviceId]);
    const launchRequested = readDeviceViewLaunchIntent(deviceScope).fullscreen;
    const previous = desktopFullscreenLaunchRef.current;
    if (launchRequested && previous?.scope !== launchScope) {
      // Employee routing settles before its desktop inventory. Do not consume the
      // destination's fullscreen request with the previous employee's stream.
      if (!compactDesktopStream || compactDesktopStream.employeeId !== activeChatEmployeeId) return;
      if (fullscreenLiveStreamId !== compactDesktopStream.streamId ||
          fullscreenDesktopStream?.employeeId !== activeChatEmployeeId) {
        if (openNativeMobileDesktop(compactDesktopStream)) {
          desktopFullscreenLaunchRef.current = { scope: launchScope, streamId: compactDesktopStream.streamId };
          return;
        }
        setDesktopStageTarget(null);
        setParticipantDesktopOpenScope(participantDesktopScope);
        setFocusedLiveStreamId(compactDesktopStream.streamId);
        setFullscreenLiveStreamId(compactDesktopStream.streamId);
        setVmDisplayVisible?.(true);
        return;
      }
      desktopFullscreenLaunchRef.current = { scope: launchScope, streamId: compactDesktopStream.streamId };
    }
    if (isMobileNativeRuntimeView()) return;
    if (launchRequested && fullscreenLiveStreamId && fullscreenLiveStreamId === previous?.streamId &&
        previous.scope === launchScope && compactDesktopStream &&
        compactDesktopStream.streamId !== previous.streamId && !fullscreenDesktopStream) {
      desktopFullscreenLaunchRef.current = { scope: launchScope, streamId: compactDesktopStream.streamId };
      setFocusedLiveStreamId(compactDesktopStream.streamId);
      setFullscreenLiveStreamId(compactDesktopStream.streamId);
      return;
    }
    if (fullscreenDesktopStream && fullscreenDesktopStream.employeeId === activeChatEmployeeId) {
      if (!launchRequested) {
        desktopFullscreenLaunchRef.current = {
          scope: launchScope,
          streamId: fullscreenDesktopStream.streamId === compactDesktopStream?.streamId ? fullscreenDesktopStream.streamId : null,
        };
      }
      updateDeviceViewFullscreen(deviceScope, true, fullscreenDesktopDeviceId);
    } else {
      desktopFullscreenLaunchRef.current = null;
      updateDeviceViewFullscreen(deviceScope, false);
    }
  }, [isChatPageActive, routeSessionId, participantDesktopScope, compactDesktopStream, fullscreenLiveStreamId,
    fullscreenDesktopStream, fullscreenDesktopDeviceId, activeChatEmployeeId, runtimeDeviceId, setVmDisplayVisible]);
  const companionPaneVisible = Boolean(
    companionPage && !companionShowingDesktop && (activeChatSessionId || chatPanelPending) &&
    !isCompactStreamViewport && !isMobileEmbeddedNewChat && !fullscreenLiveStreamId
  );
  const companionPagePreview = companionPage && routeSessionId && !isCompactStreamViewport && !isMobileEmbeddedNewChat ? (
    <PagePreviewCard
      key={`page:${companionPage}`}
      label={CHAT_COMPANION_PAGE_LABELS[companionPage]}
      icon={companionPage === 'tasks' ? ListTodo : FolderGit2}
      selected={companionPaneVisible}
      onSelect={() => { setFullscreenLiveStreamId(null); showCompanionDesktop(routeSessionId, false); }}
      frameRef={setCompanionThumbnail}
    />
  ) : null;
  const desktopPreview = compactDesktopStream?.sessionId ? (
      <CollapsedStreamPreview
        key="page-desktop"
        sessionId={compactDesktopStream.sessionId}
        streamId={compactDesktopStream.streamId}
        stream={compactDesktopStream}
        deviceId={runtimeDeviceId}
        emphasized
        selected={!companionPaneVisible}
        allowLiveWebRtcPreview={false}
        onExpand={() => {
          if (companionPaneVisible && routeSessionId) {
            showCompanionDesktop(routeSessionId, true);
          } else if (compactDesktopStream === stableEmbeddedLiveStream || compactDesktopStream === desktopLiveStream) {
            handleSelectLiveStreamTile(compactDesktopStream.streamId, compactDesktopStream.sessionId);
          } else {
            void handleFocusedDesktopAction({ focusStream: false }).then(result => {
              if (result) handleFocusLiveStream(result.sessionId, result.streamId);
            });
          }
        }}
      />
    ) : companionPagePreview && routeSessionId ? (
      <PagePreviewCard
        key="page-desktop"
        label="Desktop"
        icon={Monitor}
        selected={!companionPaneVisible}
        onSelect={() => showCompanionDesktop(routeSessionId, true)}
      />
    ) : null;
  const compactDesktopPreview =
    chatDesktopParticipants.participants.length > 0 ? (
      <>
        {companionPagePreview}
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
            selected={!companionPaneVisible && selectedDesktopParticipant?.deviceId === participant.deviceId}
            allowLiveWebRtcPreview={false}
            onExpand={() => {
              if (companionPaneVisible && routeSessionId) {
                showCompanionDesktop(routeSessionId, true);
                if (selectedDesktopParticipant?.deviceId === participant.deviceId) return;
              }
              openChatDesktopFullscreen(participant);
            }}
          />
        ))}
      </>
    ) : (
      companionPagePreview
        ? <>{companionPagePreview}{desktopPreview}</>
        : desktopPreview
    );
  const rightChatPanelOpen = Boolean(
    activeChatSessionId || chatPanelPending
  );
  // The session can control only its own project. It never chooses the workspace tab.
  const activeChatContext = useSessionConversationStore(state => activeChatSessionId
    ? (effectiveRemoteDeviceId
        ? selectEmployeeConversation(state.conversations, activeChatSessionId, { deviceId: effectiveRemoteDeviceId })
        : state.getConversation(activeChatSessionId))?.sessionContext
    : undefined);
  const displayScope = JSON.stringify([submissionAccount, selectedEmployee.teamId]);
  const [display, setDisplay] = React.useState<{ scope: string; id: string } | null>(null);
  const displayId = display?.scope === displayScope ? display.id : undefined;
  const lastProject = React.useRef<{ scope: string; surface: typeof selectedProjectSurface } | null>(null);
  const previousSurface = lastProject.current?.scope === displayScope ? lastProject.current.surface : null;
  const resolvedSurface = (activeChatSessionId ? previousSurface ?? embeddableSurface(activeChatContext?.projectSurface) : null) ??
    selectedProjectSurface ?? (restoringProject ? previousSurface : null);
  const webviews = (projectCatalog ?? []).filter(project =>
    project.enabled && isVisibleRegisteredProject(project) && (!project.requires_mount || project.mountedPath) && embeddableSurface(project.surface)
  );
  // Only the conversation's own page can receive its control session.
  const currentSurface = embeddableSurface(resolvedSurface);
  const matching = currentSurface && webviews.find(project =>
    embeddableSurface(project.surface)?.url === currentSurface.url &&
    (activeChatSessionId || registeredProjectId === project.id)
  );
  // A preview changes only the display, never the destination of a new task.
  const preview = displayId
    ? webviews.find(project => project.id === displayId && project !== matching)
    : !currentSurface && !restoringProject ? webviews[0] : undefined;
  const projectSurface = embeddableSurface(preview?.surface ?? resolvedSurface);
  const mountedSurface = projectSurface;
  React.useLayoutEffect(() => {
    lastProject.current = { scope: displayScope, surface: projectSurface };
  }, [displayScope, projectSurface]);
  const [defaultView, setStreamPaneView] = useStreamPaneView(projectSurface);
  const deviceLaunch = readDeviceViewLaunchIntent({ employeeId: activeChatEmployeeId, deviceId: runtimeDeviceId });
  const projectChosen = displayId === 'current' || preview || (matching && matching.id === displayId);
  const deviceRequested = displayId === 'desktop' || isRemoteLaunchedDesktopView ||
    (!displayId && Boolean(deviceLaunch.registeredDeviceId || deviceLaunch.fullscreen));
  const streamPaneView = deviceRequested
    ? 'device' : projectChosen ? 'project' : defaultView;
  const expandedDockChat = useWebChatDockStore(state => Boolean(activeChatIdentityKey &&
    state.chats.some(chat => miniChatIdentityKey(chat) === activeChatIdentityKey)));
  const showConversationTextOnly = conversationPrefersTextOnly &&
    (isCompactStreamViewport || isAuditChatRoute);
  // Hidden, not closed: the page keeps its state while another view covers the stage.
  const projectSurfaceCovered = showConversationTextOnly || companionPaneVisible || Boolean(fullscreenLiveStreamId || avatarMonitorTarget) ||
    employeeConnectionPending && Boolean(pairingRequired || remoteBootstrapError);
  const projectSurfaceShown = Boolean(projectSurface) && streamPaneView === 'project' && !projectSurfaceCovered;
  // The roster and project catalog arrive independently. Don't start a desktop
  // preview or mark it selected while the default project is still resolving.
  const awaitingProject = isRemoteScopedRoute && !deviceRequested && !projectSurfaceCovered &&
    !projectSurface && restoringProject && !isProjectsPage && !localPhone;
  const [expiredScope, setExpiredScope] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!awaitingProject) return;
    // A disconnected catalog must not leave a desktop-only workspace blocked.
    const timer = window.setTimeout(() => setExpiredScope(displayScope), 10000);
    return () => window.clearTimeout(timer);
  }, [awaitingProject, displayScope]);
  const projectPending = awaitingProject && expiredScope !== displayScope;
  // CSS visibility and inert leave the covered desktop decoding video. Release only its viewer.
  const focusedStreamVisible = chatSurfaceVisible && !projectSurfaceShown && !projectPending;
  const [projectExpandedUrl, setProjectExpandedUrl] = React.useState<string | null>(null);
  const setProjectExpanded = React.useCallback((expanded: boolean) => {
    setProjectExpandedUrl(expanded ? projectSurface?.url ?? null : null);
  }, [projectSurface?.url]);
  const projectSurfaceExpanded = projectSurfaceShown && projectExpandedUrl === projectSurface?.url;
  const showDesktopLauncher = Boolean(deferSelfPreview && !rightChatPanelOpen &&
    !participantPrimaryStream && !fullscreenLiveStreamId && !employeeConnectionPending && !companionPaneVisible);
  const hasVisibleStreamSurface =
    (projectSurfaceShown || (showVmStreamStage && Boolean(hasPrimaryStreamStageSurface || participantPrimaryStream || showDesktopLauncher))) && !showConversationTextOnly;
  // Collapsed chats still leave a row of bars along the bottom that the composer must clear.
  const windowedChatsPresent = useWebChatDockStore(state => state.chats.length > 0);
  // Collapsed (minimized) windowed chats leave the stream free, so only expanded ones count.
  const windowedChatsOpen = useWebChatDockStore(state => state.chats.some(chat => !chat.minimized));
  const showTabs = !isProjectsPage && !isRemoteLaunchedDesktopView && !projectSurfaceCovered && !projectSurfaceExpanded;
  const chatTarget = installedLaunchEmployeeId || sessionLaunchEmployeeId || employeeId;
  const showNewChatComposer =
    !projectSurfaceExpanded &&
    !isRemoteLaunchedDesktopView &&
    !fullscreenLiveStreamId &&
    // An expanded chat replaces the composer.
    !rightChatPanelOpen;
  const emptyPanel = !isCompactStreamViewport && showTabs && showNewChatComposer &&
    !draft && !pendingAttachments.length && !pairingRequired && !shouldShowEmployeeLoading && Boolean(chatTarget);
  const panelVisible = rightChatPanelOpen || emptyPanel;
  const splitPanel = emptyPanel || (rightChatPanelOpen && !isCompactStreamViewport && !showConversationTextOnly);
  React.useLayoutEffect(() => {
    if (!splitPanel || !isChatPageActive) return;
    const root = document.documentElement;
    root.style.setProperty('--aglit-chat-panel-inset', `${chatPanelWidth + 14}px`);
    return () => { root.style.removeProperty('--aglit-chat-panel-inset'); };
  }, [splitPanel, isChatPageActive, chatPanelWidth]);
  // Shown over any visible stream on the desktop layout, with or without a chat expanded.
  // Not in full screen: there the dock holds the desktop actions.
  const showStreamToolbar =
    hasVisibleStreamSurface && !isCompactStreamViewport && !fullscreenLiveStreamId && !isRemoteLaunchedDesktopView;
  React.useEffect(() => {
    if (!activeChatSessionId || routeView !== 'chat' || isMobileEmbeddedNewChat) return;
    const frame = window.requestAnimationFrame(() => {
      chatDrawerElementRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeChatSessionId, routeView, isMobileEmbeddedNewChat]);
  const handleChatPanelResizePointerDown = React.useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      if (typeof window === 'undefined' || !splitPanel) return;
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
    [splitPanel]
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
    () => {
      if (activeChatSessionId) {
        if (activeChatEmployeeId && typeof window !== 'undefined' && isFloatingChatViewport(window)) {
          const conversationRecord =
            effectiveRemoteDeviceId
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
      effectiveRemoteDeviceId,
      openMiniChat,
      pushRemoteRoute,
      routeChatEmployeeId,
      setCurrentView,
    ]
  );
  const [panelModel, setPanelModel] = React.useState<{ scope: string; value: ChatModelPickerProps['value'] }>();
  const panelScope = JSON.stringify([projectScopeKey, chatTarget]);
  React.useEffect(() => {
    if (!emptyPanel) setPanelModel(undefined);
  }, [emptyPanel]);
  const panelPicker: ChatModelPickerProps = {
    employeeId: chatTarget ?? '',
    deviceId: effectiveRemoteDeviceId,
    value: panelModel?.scope === panelScope ? panelModel.value : undefined,
    onChange: async value => setPanelModel({ scope: panelScope, value }),
  };
  const handleNewChat = useNewChatAction(
    chatTarget,
    effectiveRemoteDeviceId,
    handleOpenNewChatPage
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
        selectedEmployeeId: selectedEmployee.id,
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
    handleSubmit,
    isRemoteScopedPage,
    pendingAttachment,
    queuedMessages.length,
    selectedEmployee,
  ]);

  const handleRecentEmployeeSelect = (deviceId: string) => {
    selectEmployeeDevice(deviceId);
    setChatsDrawerOpen(false);
  };


  const projectControls = (
    <NewChatProjectCard
      employeeSelector={emptyPanel ? undefined : projectEmployeeSelector}
      catalog={projectCatalog}
      deviceSelectorHostRef={setDeviceSelectorHost}
      // Phone peers come from the workspace roster rather than desktop inventory.
      deviceSelector={!localPhone && (!showVmStreamStage || !participantPrimaryStream) &&
        (useLocalDesktopTransport || runtimeDeviceId) ? (
        <ComposerDeviceSelector employeeId={projectEmployeeId || activeChatEmployeeId} deviceId={runtimeDeviceId}
          localTransport={useLocalDesktopTransport} onSelect={chatDesktopParticipants.setSelectedId} />
      ) : undefined}
      key={projectScopeKey}
      employeeId={localPhone ? projectEmployeeId ?? '' : requestedProjectEmployeeId}
      deviceId={effectiveRemoteDeviceId ?? undefined}
      teamId={selectedEmployee.teamId || undefined}
      teamName={selectedEmployee.label}
      value={selectedProjectDirectory}
      projectLabel={projectDirectoryLabel}
      projects={registeredProjects}
      preferenceError={projectPreferenceError}
      disabled={launchingText || launchingVoice || initializingSession}
      onSelect={(path, project) => {
        pendingNativeTab = undefined;
        setDisplay({ scope: displayScope, id: 'current' });
        selectProjectDirectory(path, project);
      }}
      onOpenChange={setProjectPickerOpen}
    />
  );
  const desktopTabs: Display[] = [];
  const addHost = (host: string, name: string, open: () => void,
    attached: readonly { deviceId: string; displayName: string; platform?: string }[] = []) => {
    const select = (device?: { deviceId: string; displayName: string }) => {
      pendingNativeTab = undefined;
      // A phone has one native session. Switch it only on an explicit tab
      // selection, never while restoring a display from a previous chat.
      if (isNativeRemoteSessionContext() && !workspace.computers.length &&
          host !== getRemoteDeviceId() && !nativeAgent) {
        if (draft.trim() || pendingAttachments.length || queuedMessages.length) {
          showError('Finish or save your draft and pending messages before switching computers.');
          return;
        }
        const computers = getMobileComputersBridge();
        const tab = submissionAccount ? { account: submissionAccount, host, device, expiresAt: Date.now() + 30_000 } : undefined;
        pendingNativeTab = tab;
        if (computers?.selectRemote) {
          void computers.selectRemote({ id: host }).catch(() => {
            if (pendingNativeTab === tab) pendingNativeTab = undefined;
            if (computers === getMobileComputersBridge()) showError('Could not switch computers. Check your connection and try again.');
          });
        } else {
          selectEmployeeDevice(host);
        }
        return;
      }
      setMobileDisplay(device
        ? { host, id: device.deviceId, name: device.displayName, account: submissionAccount }
        : null);
      open();
    };
    const computer = headerSelectorDevices.find(device => device.deviceId === host);
    const { src } = resolveEmployeeDesktopPreview(computer ?? { deviceId: host, deviceName: name });
    desktopTabs.push({ id: `device:${host}`, label: name, previewSrc: src, open: () => select() });
    // A simulator ID is local to its host. Never route it as a computer or a chat recipient.
    const devices = new Map(attached.map(device => [device.deviceId, device]));
    if (host === runtimeDeviceId || (useLocalDesktopTransport && host === activeDesktop)) {
      for (const device of chatDesktopParticipants.devices) {
        if (device.kind === 'phone' || device.kind === 'tablet') devices.set(device.deviceId, device);
      }
    }
    for (const device of devices.values()) {
      if (device.platform !== 'ios' && device.platform !== 'android') continue;
      desktopTabs.push({
        id: `mobile:${host}:${device.deviceId}`, label: device.displayName, host: name,
        mobile: { hostId: host, deviceId: device.deviceId },
        open: () => select(device),
      });
    }
  };
  if (workspace.computers.length) {
    for (const computer of workspace.computers) {
      addHost(computer.deviceId, computer.name, () => {
        if (workspace.select(computer.deviceId)) {
          setDisplay({ scope: displayScope, id: 'desktop' });
          setStreamPaneView('device');
          setVmDisplayVisible?.(true);
        }
      }, computer.devices);
    }
  } else {
    for (const device of headerSelectorDevices) {
      if (device.enabled === false || device.localOnly || (isRemoteScopedRoute && !nativeAgent && !remoteHeaderDevices.length)) continue;
      addHost(device.deviceId, toEmployeeNameFromDevice(device) || 'Desktop', () => showDesktop(device), device.attachedDevices);
    }
  }
  desktopTabs.sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }) ||
    a.id.localeCompare(b.id));
  function showDesktop(device: RemoteHeaderDeviceOption) {
    setDisplay({ scope: displayScope, id: 'desktop' });
    setStreamPaneView('device');
    const owner = getDeviceEmployeeEmployeeId(device) || device.employeeId;
    if (device.deviceId === headerSelectorSelectedDeviceId) {
      setDesktopStageTarget(null);
      chatDesktopParticipants.setSelectedId(null);
      setFocusedLiveStreamId(compactDesktopStream?.streamId ?? null);
      setVmDisplayVisible?.(true);
    } else if (owner && isRemoteScopedRoute && !nativeAgent) {
      // A display selection must not change the recipient of an open chat or draft.
      const sessionId = buildRemoteDesktopStreamSessionId({ deviceId: device.deviceId, remoteScoped: true });
      const desktop = Object.values(useLiveStreamStore.getState().streams[sessionId] ?? {}).find(stream =>
        isDesktopLiveStream(stream) && stream.employeeId === owner && stream.status === 'running' && !stream.registeredDeviceId
      );
      // Never inherit the previous computer's stream ID, frame paths or input geometry.
      const stream = desktop ?? buildDesktopPlaceholder(
        { id: 'initial-desktop', displayName: device.deviceName, type: 'desktop', alias: 'desktop', layout: 'focused' },
        sessionId, owner, { desktopPlatform: device.platform },
      );
      selectMountedDesktop({ employeeId: owner, deviceId: device.deviceId, sessionId, stream }, false);
    } else {
      selectEmployeeDevice(device.deviceId);
    }
  }
  React.useLayoutEffect(() => {
    const tab = pendingNativeTab;
    if (!tab) return;
    if (Date.now() > tab.expiresAt || (submissionAccount && submissionAccount !== tab.account)) {
      pendingNativeTab = undefined;
      return;
    }
    // The native bridge, route and roster settle independently. Use the same
    // selection path as a second tap only when they all describe the new host.
    if (submissionAccount !== tab.account || !isNativeRemoteSessionContext() || nativeAgent ||
        runtimeDeviceId !== tab.host || taskRouteDeviceId !== tab.host || getRemoteDeviceId() !== tab.host) return;
    const target = remoteHeaderDevices.find(item => item.deviceId === tab.host && !item.localOnly && item.enabled !== false);
    if (!target || target.employeeTeam?.id !== selectedEmployee.teamId) return;
    pendingNativeTab = undefined;
    setMobileDisplay(tab.device
      ? { host: tab.host, id: tab.device.deviceId, name: tab.device.displayName, account: tab.account }
      : null);
    showDesktop(target);
  });
  // The chat route may switch its transport to another employee. Restore the
  // display from the current team roster, never from a previous session's frame.
  const lastDisplay = React.useRef({ scope: displayScope, route: headerSelectorSelectedDeviceId,
    device: primaryStreamDeviceId });
  React.useLayoutEffect(() => {
    const previous = lastDisplay.current;
    lastDisplay.current = { scope: displayScope, route: headerSelectorSelectedDeviceId, device: primaryStreamDeviceId };
    if (isNativeRemoteSessionContext() || previous.scope !== displayScope || previous.route === headerSelectorSelectedDeviceId ||
        !activeChatSessionId || !isRemoteScopedRoute || nativeAgent || projectSurfaceShown || projectPending ||
        fullscreenLiveStreamId || !previous.device || previous.device === headerSelectorSelectedDeviceId) return;
    const selected = headerSelectorDevices.find(device => device.deviceId === previous.device && device.enabled !== false && !device.localOnly);
    if (selected && (selected.employeeId || getDeviceEmployeeEmployeeId(selected))) showDesktop(selected);
  });
  const projects = webviews.map(project => ({
    id: project.id, label: project.surface?.title || project.name,
    website: embeddableSurface(project.surface)?.url,
    open: () => {
      pendingNativeTab = undefined;
      setDisplay({ scope: displayScope, id: project.id });
      if (project === matching) setStreamPaneView('project');
      if (!activeChatSessionId && project.id !== registeredProjectId) selectProjectDirectory(project.path, project);
    },
  }));
  if (currentSurface && !matching) projects.push({
    id: 'current', label: currentSurface.title, website: currentSurface.url,
    open: () => {
      pendingNativeTab = undefined;
      setDisplay({ scope: displayScope, id: 'current' });
      setStreamPaneView('project');
    },
  });

  const displayTabs = showTabs && <WorkspaceTabs
    desktops={desktopTabs}
    onStartChat={async key => {
      if (!Object.prototype.hasOwnProperty.call(workspacePrompts, key)) {
        throw new Error('Unknown workspace prompt.');
      }
      const scope = useRemoteScopeStore.getState().cacheEpoch;
      const isCurrent = () => useWebChatDockStore.getState().accountScopeKey === submissionAccount &&
        useRemoteScopeStore.getState().cacheEpoch === scope && projectTargetKeyRef.current === projectTargetKey;
      if (!isCurrent()) throw new Error('The workspace changed.');
      const sessionId = await createSession({ focus: false, skipProjectDirectory: true, autoApproveTools: false });
      const owner = getCreatedSessionEmployeeId(sessionId, chatTarget);
      if (!owner || !isCurrent()) throw new Error('The workspace changed.');
      const result = await runtimeAPI.sendMessage(workspacePrompts[key], owner, sessionId, {
        deviceId: effectiveRemoteDeviceId ?? undefined,
        clientMessageId: crypto.randomUUID(),
      });
      if (!result.success) throw new Error('Could not send the workspace prompt.');
      if (!isCurrent()) return;
      openChatViewForSession(sessionId, { mode: 'text', employeeId: owner,
        deviceId: effectiveRemoteDeviceId ?? undefined, fullScreen: true });
    }}
    projects={projects}
    active={projectPending ? '' : projectSurfaceShown ? preview?.id ?? matching?.id ?? 'current' : mobileId ? `mobile:${activeDesktop}:${mobileId}` : `device:${activeDesktop}`}
  />;
  return (
    <NewChatWorkspace
      hasConversation={Boolean(activeChatSessionId)}
      remoteDesktop={isRemoteLaunchedDesktopView}
      remoteDisplay={Boolean(vmDisplayVisible && isRemoteLaunchedDesktopView)}
      fullscreen={Boolean(fullscreenLiveStreamId) || projectSurfaceExpanded}
      projects={isProjectsPage}
      usesWindowsDragRegions={usesWindowsDragRegions}
      overlay={streamAudit && streamAudit.deviceId === selectedLiveStreamDeviceId ? (
        <StreamAuditDialog
          isOpen
          stream={streamAudit.stream}
          sessionId={streamAudit.sessionId}
          employeeId={stableSessionLaunchEmployeeId}
          deviceId={streamAudit.deviceId}
          onClose={() => setStreamAudit(null)}
        />
      ) : null}
      header={isProjectsPage || (!isRemoteLaunchedDesktopView && !fullscreenLiveStreamId && !projectSurfaceExpanded) ? (
          <>
          <EmployeePageHeader
            selector={null}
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
              if (!chatsDrawerOpen) void loadRemoteChatPage().catch(() => {});
              setChatsDrawerOpen(open => !open);
            }}
            onToggleTasks={handleOpenTasksPage}
            tasksHref={tasksHref}
            brandHref={newChatHref}
            onBrandClick={handleOpenNewChatPage}
            onNewChat={handleNewChat}
            newChatHref={newChatHref}
          />
          {!splitPanel && displayTabs}
          </>
        ) : null}
      dialogs={<>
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
        onCancelTodo={handleCancelTodo}
        onMarkTodoDone={handleMarkTodoDone}
      /></React.Suspense> : null}
      </>}
    >
          {isProjectsPage ? (
            <React.Suspense fallback={<EmployeeLoadingState />}>
              <ProjectSyncDialog
                standalone
                employeeSelector={projectEmployeeSelector}
                employeeId={projectEmployeeId}
                deviceId={projectDeviceId ?? undefined}
                teamId={selectedEmployee.teamId || undefined}
                path={selectedProjectDirectory}
                projectLabel={projectDirectoryLabel}
                projectId={registeredProjectId}
                projects={registeredProjects}
                ownsSource={ownsProjectSource}
                ownsDevice={ownsProjectDevice}
                preferenceError={projectPreferenceError}
                onSelect={selectProjectDirectory}
                onCommitLocalChanges={startLocalCommitChat}
                onStartProjectChat={startProjectChat}
                onPrefillProjectChat={openPrefilledProjectChat}
                reviewActionScope={projectTargetKey}
                onClose={handleOpenNewChatPage}
              />
            </React.Suspense>
          ) : (
            <ChatDesktopFrame
              dim={!isElectronDesktopContext() && !isMobileEmbeddedNewChat && !isMobileNativeRuntimeView() &&
                !isRemoteLaunchedDesktopView && !fullscreenLiveStreamId && !projectSurfaceExpanded}
              native={isMobileNativeRuntimeView()}
              rightChatPanelOpen={panelVisible}
              showConversationTextOnly={showConversationTextOnly}
              fullscreen={Boolean(fullscreenLiveStreamId) || projectSurfaceExpanded}
              hasVisibleStreamSurface={hasVisibleStreamSurface}
              embeddedLiveStreamExpanded={embeddedLiveStreamExpanded}
              remoteDisplay={Boolean(vmDisplayVisible && isRemoteLaunchedDesktopView)}
              style={
                {
                  '--aglit-new-chat-panel-width': `${chatPanelWidth}px`,
                  viewTransitionName: activeChatSessionId
                    ? chatPresentationTransitionName(activeChatIdentityKey!)
                    : undefined,
                } as React.CSSProperties
              }
            >
              {splitPanel && displayTabs}
              {activeChatSessionId && !isMobileEmbeddedNewChat && shouldShowConcreteChatRuntimeLoading && !localSubmittedTurn ? (
                <div
                  className="pointer-events-none absolute inset-0 z-40 flex h-full min-h-0 bg-transparent"
                  role="status"
                  aria-live="polite"
                >
                  <EmployeeLoadingState />
                </div>
              ) : null}
              {/* Placeholder the selected page stream draws over; see PageStream. */}
              {companionPaneVisible && <div
                ref={setCompanionHost}
                className="aglit-new-chat-stream-stage is-chat-open"
                data-aglit-chat-companion={companionPage}
                style={{ zIndex: 25 }}
              />}
              {companionPage === 'projects' && <PageStreamSurface page="projects" enabled={isChatPageActive}>
                <React.Suspense fallback={<EmployeeLoadingState />}>
                  <ProjectSyncDialog
                    standalone
                    besideChatView={companionProjectView ?? ''}
                    employeeId={projectEmployeeId}
                    deviceId={projectDeviceId ?? undefined}
                    teamId={selectedEmployee.teamId || undefined}
                    path={selectedProjectDirectory}
                    projectLabel={projectDirectoryLabel}
                    projectId={registeredProjectId}
                    projects={registeredProjects}
                    ownsSource={ownsProjectSource}
                    ownsDevice={ownsProjectDevice}
                    preferenceError={projectPreferenceError}
                    onSelect={selectProjectDirectory}
                    onCommitLocalChanges={startLocalCommitChat}
                    onStartProjectChat={startProjectChat}
                    onPrefillProjectChat={openPrefilledProjectChat}
                    reviewActionScope={projectTargetKey}
                    onClose={() => { if (routeSessionId) showCompanionDesktop(routeSessionId, true); }}
                  />
                </React.Suspense>
              </PageStreamSurface>}
              {(showVmStreamStage || mountedSurface) && <div
                ref={streamStageElementRef}
                className={`aglit-new-chat-stream-stage ${panelVisible ? 'is-chat-open' : ''} ${employeeConnectionPending ? 'is-employee-connecting' : ''}`}
                data-stream-count={streamStageStreams.length}
                data-windowed-chats-open={windowedChatsOpen ? 'true' : undefined}
                data-windowed-chats-present={windowedChatsPresent ? 'true' : undefined}
                data-avatar-monitor-placement={avatarMonitorTarget ? true : undefined}
                inert={Boolean(avatarMonitorTarget)}
                aria-busy={employeeConnectionPending && !pairingRequired && !remoteBootstrapError || undefined}
              >
                {projectPending ? (
                  <div role="status" aria-label="Loading workspace" className="absolute inset-0 z-10 grid place-items-center">
                    <Loader2 aria-hidden size={22} className="animate-spin opacity-60" />
                  </div>
                ) : employeeConnectionPending && (
                  <div className="absolute inset-0 z-10 flex min-h-0 flex-col overflow-auto bg-white">
                    {pairingRequired ? (
                      <React.Suspense fallback={<EmployeeLoadingState />}>
                        <RemoteStreamVerification embedded onComplete={completePairing ?? undefined} />
                      </React.Suspense>
                    ) : remoteBootstrapError ? (
                      <div className="m-auto flex max-w-md flex-col items-center gap-4 p-5 text-center" role="status">
                        <p>{remoteBootstrapError}</p>
                        <RemoteConnectionFailureDetails value={connectionFailure} />
                        {isRemoteClientUpdateRequired(remoteBootstrapError) && (
                          <a className="underline" href={new URL(newChatHref, getPublicAppOrigin()).href} target="_blank" rel="noopener noreferrer">Open web app</a>
                        )}
                        {onRetryRemoteBootstrap && <button type="button" className="rounded-lg bg-neutral-900 px-4 py-2 text-sm text-white" onClick={onRetryRemoteBootstrap}>{bootstrapRetryLabel}</button>}
                      </div>
                    ) : (
                      <EmployeeStreamThumbnail
                        src={devicePreviewSrcs[headerSelectorSelectedDeviceId]}
                        platform={headerSelectorDevices.find(device => device.deviceId === headerSelectorSelectedDeviceId)?.platform}
                        displayName={selectedEmployeeDisplayName}
                        className="h-full w-full overflow-hidden rounded-none"
                      />
                    )}
                  </div>
                )}
                {mountedSurface ? (
                  <div
                    className={projectSurfaceShown
                      ? `aglit-project-preview absolute inset-0 z-[15] flex flex-col bg-[#000] ${showNewChatComposer && !isMobileEmbeddedNewChat ? '[html[data-aglit-mobile-layout=true]_&]:pb-[calc(6rem+env(safe-area-inset-bottom))]' : ''}`
                      : 'hidden'}
                  >
                    <ProjectSurfacePane
                      key={mountedSurface.url}
                      surface={mountedSurface}
                      controlSession={projectSurface && rightChatPanelOpen && activeChatContext?.projectSurface?.url === resolvedSurface?.url && activeChatContext?.projectSurface && !preview
                        ? activeChatSessionId ?? undefined : undefined}
                      view={!projectSurface || projectSurfaceCovered ? 'device' : streamPaneView}
                      onViewChange={setStreamPaneView}
                      expanded={projectSurfaceExpanded}
                      onExpandedChange={setProjectExpanded}
                      floating
                    />
                  </div>
                ) : null}
                <div className={`h-full min-h-0 w-full ${employeeConnectionPending || projectSurfaceShown || projectPending ? 'invisible pointer-events-none' : ''}`} inert={employeeConnectionPending || projectSurfaceShown || projectPending}>
                  {showDesktopLauncher ? (
                    <div className="flex h-full w-full items-center justify-center bg-slate-900">
                      <p role="status" className="px-5 text-center text-sm text-white">
                        You’re viewing this computer. Choose another computer to see its desktop.
                      </p>
                    </div>
                  ) : (
                  <StreamToolbarContext.Provider value={streamToolbar}>
                  <AssignedDeviceSelectorHostContext.Provider value={deviceSelectorHost}>
                  <ChatSurfaceVisibleContext.Provider value={focusedStreamVisible}>
                    <NewChatFocusedStreamStage
                      avatarMonitorActive={Boolean(avatarMonitorTarget)}
                      connectionPending={employeeConnectionPending}
                      primaryStream={participantPrimaryStream}
                      employeeId={
                        desktopStageTarget?.employeeId ??
                        focusedEmployeeDesktop?.employeeId ??
                        (isDeviceScopedDesktop ? deviceDesktopEmployeeId : employeeId)
                      }
                      streamControlSessionId={
                        desktopChatSessionId ??
                        desktopStageTarget?.sessionId ??
                        focusedEmployeeDesktop?.sessionId ??
                        (isDeviceScopedDesktop
                          ? streamOnlySessionId
                          : (streamStagePrimaryStream?.sessionId ??
                            preservedStreamSessionId ??
                            streamOnlySessionId))
                      }
                      primaryConfiguredStream={streamStagePrimaryConfiguredStream}
                      primaryLaunchState={streamStagePrimaryLaunchState}
                      primaryLaunchMessage={
                        desktopStreamStartState !== 'error' ? null
                          : desktopStreamStartMessage === 'offline'
                            ? `${selectedEmployeeDisplayName?.trim() || 'This computer'} is offline`
                            : `Can't reach ${selectedEmployeeDisplayName?.trim() || 'this computer'}`
                      }
                      chatOpen={rightChatPanelOpen}
                      attachmentSessionId={attachmentSessionId}
                      attachmentStorageKey={attachmentKey}
                      fullscreenLiveStreamId={fullscreenLiveStreamId}
                      deviceId={desktopStageTarget?.deviceId ?? (useLocalDesktopTransport ? undefined : focusedEmployeeDesktop?.deviceId ?? runtimeDeviceId)}
                      employeeName={
                        (desktopStageTarget && headerSelectorDevices.find(device => device.deviceId === desktopStageTarget.deviceId)?.deviceName) ??
                        focusedEmployeeDesktop?.displayName ??
                        selectedAssistant?.name ??
                        selectedAssistantId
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
                        returnFromRegisteredDeviceStream();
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
                        desktopStreamStartFailuresRef.current = 0;
                        setDesktopStreamStartMessage(null);
                        setDesktopStreamReconnecting(true);
                        setDesktopStreamStartState('starting');
                        void handleFocusedDesktopAction({
                          focusStream: true,
                          suppressErrorToast: true,
                        });
                      }}
                    />
                  </ChatSurfaceVisibleContext.Provider>
                  </AssignedDeviceSelectorHostContext.Provider>
                  </StreamToolbarContext.Provider>
                  )}
                </div>
                {showStreamToolbar && !employeeConnectionPending && !projectSurfaceExpanded ? (
                  <div ref={setStreamToolbar} data-stream-toolbar=""
                    className={projectSurfaceShown ? 'hidden' : 'pointer-events-none absolute inset-x-2 top-2 z-[60] flex flex-wrap items-start justify-end gap-1.5 [html[data-aglit-mobile-layout=true]_&]:hidden'}
                  />
                ) : null}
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

                {demoDeviceHint ? (
                  <div className="absolute left-4 top-4 z-20 flex items-center gap-2">
                    {demoDeviceHint ? (
                      <span className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-amber-200 bg-white/70 text-amber-600 shadow-sm backdrop-blur">
                        <AlertTriangle className="h-3.5 w-3.5" />
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>}

              {showNewChatComposer && !emptyPanel ? (
                <div className="aglit-new-chat-composer-dock pointer-events-none z-20 flex w-full flex-col items-center gap-2 px-4">
                  <MovableNewChatGroup>
                    {!showTabs && projectControls}
                    <NewChatComposer
                      employeeId={sessionLaunchEmployeeId || employeeId}
                      agentDisplayName={agentDisplayName}
                      placeholderText={composerPlaceholder}
                      attachmentSessionId={composerAttachmentSessionId}
                      attachmentStorageKey={composerAttachmentKey}
                      draft={draft}
                      onDraftChange={handleDraftChange}
                      onSubmit={(draftOverride?: string) => {
                        reportDevVoice('chat-send-tap');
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
                      autoFocus={isChatPageActive && !chatsDrawerOpen && !rightChatPanelOpen && !projectPickerOpen &&
                        !(employeeConnectionPending && (pairingRequired || remoteBootstrapError))}
                    />
                  </MovableNewChatGroup>
                </div>
              ) : null}

              <aside
                ref={chatDrawerElementRef}
                className={`aglit-new-chat-drawer absolute inset-0 z-30 h-full w-full rounded-[12px] border-0 bg-white shadow-none sm:rounded-[20px] ${
                  panelVisible && !isMobileEmbeddedNewChat && !pendingSubmission && !localSubmittedTurn
                    ? 'transition-all duration-300 ease-out'
                    : ''
                } ${
                  panelVisible
                    ? 'translate-x-0 opacity-100'
                    : 'pointer-events-none translate-x-[calc(100%+2rem)] opacity-0'
                }`}
                aria-hidden={!panelVisible}
              >
                {panelVisible ? (
                  <button
                    type="button"
                    className="aglit-new-chat-panel-resize-handle absolute -left-2 top-5 z-40 h-[calc(100%-2.5rem)] w-4 cursor-col-resize rounded-full text-transparent outline-none transition focus-visible:ring-2 focus-visible:ring-neutral-900/20"
                    aria-label="Resize chat panel"
                    onPointerDown={handleChatPanelResizePointerDown}
                  >
                    Resize chat panel
                  </button>
                ) : null}
                {emptyPanel && chatTarget ? (
                  <React.Suspense fallback={null}>
                    <div className="aglit-new-chat-embedded-panel flex h-full min-h-0 w-full flex-col overflow-hidden">
                      <ChatDialog
                        key={JSON.stringify([submissionAccount, effectiveRemoteDeviceId, chatTarget])}
                        isOpen onClose={() => {}} employeeId={chatTarget} deviceId={effectiveRemoteDeviceId}
                        sessionId={null} mode="text" allowSessionActions hideHeader
                        sessionApiConfig={isRemoteScopedRoute || isRemoteScopedPage ? remoteChatSessionApi : undefined}
                        useOverlayChrome={false} useCardChrome={false} layout="public"
                        allowAgentNavigation={false} headerVariant="publicChat"
                        suppressHeaderBorder suppressPublicStreamPane allowAppCapture
                        containerClassName="aglit-new-chat-embedded-chat aglit-remote-chat-layout flex flex-1 min-h-0 max-h-full bg-transparent"
                        agentConfigOverride={{ id: chatTarget, name: agentDisplayName,
                          examplePhrases: toEmployeeExamplePhrases(agentExamplePhrases) }}
                        additionalStreamPreview={compactDesktopPreview ?? undefined}
                        onRequestStreamSelect={openChatDesktopFullscreen}
                        onAvatarMonitorTargetChange={setAvatarMonitorTarget}
                        waitForFirstTurn={isRemoteScopedRoute || isRemoteScopedPage}
                        onSessionIdChange={id => {
                          if (id) openChatViewForSession(id, { employeeId: chatTarget, fullScreen: true });
                        }}
                        draftWorkingDirectory={selectedProjectDirectory ?? undefined}
                        draftModelPicker={panelPicker}
                        headerOverride={({ settingsId, blank }) => <>
                          <CompactChatHeader
                            chat={{ sessionId: '', title: '', employeeId: chatTarget, deviceId: effectiveRemoteDeviceId,
                              participants: [{ id: chatTarget, name: agentDisplayName }] }}
                            onNewRecipient={expandMiniChat} settingsId={settingsId}
                          />
                          {blank && (!settingsId || settingsId === `agent:${chatTarget}`) && (
                            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 pb-2">
                              <div className="min-w-0 max-w-full">{projectControls}</div>
                              <ChatModelPicker {...panelPicker} inline />
                            </div>
                          )}
                        </>}
                      />
                    </div>
                  </React.Suspense>
                ) : activeChatSessionId ? (
                  <React.Suspense fallback={localSubmittedTurn ? <NewChatSubmissionPreview submission={localSubmittedTurn} additionalStreamPreview={compactDesktopPreview} /> : pendingSubmission ? <NewChatSubmissionPreview submission={pendingSubmission} additionalStreamPreview={compactDesktopPreview} /> : isMobileEmbeddedNewChat ? <EmployeeLoadingState /> : null}><RemoteChatPage
                    key={JSON.stringify([submissionAccount, routeDeviceId ?? effectiveRemoteDeviceId, activeChatSessionId])}
                    localSubmissionPreview={localSubmittedTurn ? (
                      <NewChatSubmissionPreview submission={localSubmittedTurn} additionalStreamPreview={compactDesktopPreview} />
                    ) : undefined}
                    onLocalSubmissionResolved={localSubmittedTurn
                      ? () => {
                          mountedConcreteChatRuntimeSessionRef.current = activeChatSessionId;
                          releaseSubmissionHandoff(localSubmittedTurn);
                        }
                      : undefined}
                    initialSurface={isCompactStreamViewport || expandedDockChat ? undefined : 'desktop'}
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
                    onEmbeddedClose={isCompactStreamViewport ? closeActiveChatPanel : undefined}
                  /></React.Suspense>
                ) : chatPanelPending && pendingSubmission ? (
                  <NewChatSubmissionPreview submission={pendingSubmission} additionalStreamPreview={compactDesktopPreview} />
                ) : null}
              </aside>
            </ChatDesktopFrame>
          )}
    </NewChatWorkspace>
  );
});
