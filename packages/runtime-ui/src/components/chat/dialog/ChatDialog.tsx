import { ASK_ONCALL_PHRASES, isDeviceOncall } from '../new-chat/AskOncallButton';
import { agentSettingsAction } from '../../settings/agent-settings-action';
import { pendingApprovalItems } from '../../../utils/pendingApprovalGroups';
import { withLocalUserMessageIdentity } from './localUserMessage';
import { AvatarRoom } from '../avatar/AvatarRoom';
import { defaultStorybookForEmployee } from '@aglit-ai/types';
import { AvatarScene } from '../avatar/AvatarScene';
import { useStorybook } from '../avatar/useStorybook';
import { useCodexVoiceAvailability } from '../../../hooks/useCodexVoiceAvailability';
import { isMobileNativeRuntimeView, isPrivateNativeRuntimeView, mobileNativeRuntimeBridge, mobileNativeRuntimeVoiceAvailable } from '../../../api/private-native-runtime';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { SessionAudioPlayer } from './SessionAudioPlayer';
import { ProjectSurfacePane, embeddableSurface, useStreamPaneView } from './ProjectSurfacePane';
import { useSessionAudioPlayback } from './useSessionAudioPlayback';

import {
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {
  AgentSecurityConfig,
  LiveStream,
  SessionConversation,
  SessionMessage,
} from '@aglit-ai/types';
import { isNativeApprovalPausedAction, normalizeProviderInput } from '@aglit-ai/types';
import { Loader2, UserRound, X } from 'lucide-react';

import analyticsService from '../../../analytics';
import { runtimeAPI } from '../../../api/runtime-api';
import { buildRemoteAccessViewPath, getRemoteRouteState, getRemoteSessionId } from '../../../config/api';
import { consumeMobileVoiceLaunch, getMobileVoiceLaunchScope, readMobileVoiceLaunch } from '../../../utils/mobileVoiceLaunch';
import { reportDevVoice } from '../../../utils/devVoiceDiagnostics';
import { isElectronDesktopContext } from '../../../config/app-execution-context';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import { useConversationPipeline } from '../../../hooks/useConversationPipeline';
import { useEscapeToClose } from '../../../hooks/useEscapeToClose';
import { useOAuthRealtimeVoice } from '../../../hooks/useOAuthRealtimeVoice';
import { useOAuthVoiceTimeline } from '../../../hooks/useOAuthVoiceTimeline';
import { usePersistedTaskMetadata } from '../../../hooks/usePersistedTaskTitle';
import { useToast } from '../../../hooks/useToast';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useVoicePlayback } from '../../../hooks/useVoicePlayback';
import { useTypedTranslation } from '../../../i18n';
import { RemoteFileEditorPage } from '../../../pages/RemoteFileEditorPage';
import { type Agent, useAgentStore } from '../../../stores/agentStore';
import { useAttachmentStorageKey, useAttachmentStore } from '../../../stores/attachmentStore';
import type { PendingAttachmentState } from '../../../stores/attachmentStore';
import {
  type SessionStreamMap,
  isDesktopStream,
  isStreamRunning,
  useLiveStreamStore,
} from '../../../stores/liveStreamStore';
import { usePageStore } from '../../../stores/pageStore';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { useRemoteBootstrapStore } from '../../../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../../../stores/remoteRouteStore';
import {
  scopedConversationKey,
  selectScopedConversation,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import {
  deriveSessionActivityState,
  useSessionStreamingStore,
} from '../../../stores/sessionStreamingStore';
import { useVoiceServiceStore } from '../../../stores/voiceServiceStore';
import {
  registerApprovalHandlers,
  registerTTSPlayer,
  unregisterApprovalHandlers,
  unregisterTTSPlayer,
  useVoiceSessionStore,
} from '../../../stores/voiceSessionStore';
import type { ApiAgent } from '../../../types/api';
import type { MCPTool } from '../../../types/toolTypes';
import { resolveConversationDisplayTitle } from '../../../utils/conversationDisplayTitle';
import { detectMobileEmbed } from '../../../utils/mobileEmbed';
import { readPersistedTaskPresentationMetadata, readTaskCompletionStatus, resolveSessionTaskId, type PersistedTaskPresentationMetadata } from '../../../utils/persistedTaskTitle';
import { followOpenTaskReassignment } from '../../../utils/taskReassignmentNavigation';
import { HandoffUnreachableError } from '../../../utils/chatRouteTarget';
import { describeUnreachableHandoff } from '../../../utils/handoffUnreachableMessage';
import { peekRemoteDeviceInventory } from '../../../stores/remoteDeviceInventory';
import {
  isRemoteScopedLocation,
  readPreferredRemoteChatDesktopSnapshot,
  readPreferredRemoteChatTerminalSession,
  setPreferredRemoteChatTerminalSession,
} from '../../../utils/remoteScopedNavigation';
import { requireTouchId, shouldRequireTouchId } from '../../../utils/touchId';
import { fetchArrayBufferWithSignedHeaders } from '../../shared/SecureMedia';
import type { TerminalSessionDescriptor } from '../../terminal/InteractiveTerminal';
import { stripPastedTags } from '../PastedContentInput';
import {
  type RemoteCameraApprovalControls,
  RemoteCameraProvider,
  type RemoteCameraRequest,
} from '../RemoteCameraCapture';
import { TaskAdmissionBanner } from '../TaskAdmissionBanner';
import { TaskTriggerSettingsCard } from '../TaskTriggerSettingsCard';
import { CollapsedStreamPreview } from '../live-stream/CollapsedStreamPreview';
import { StreamPreviewTray } from '../live-stream/StreamPreviewTray';
import { resolveEmployeeDesktopPreview } from '../../aglit/EmployeeStreamThumbnail';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import { PersistentLiveStreamSurface } from '../live-stream/PersistentLiveStreamSurface';
import { canRenderInLiveStreamSurface } from '../live-stream/liveStreamSurfaceEligibility';
import {
  resolvePersistentLiveStreamSelection,
} from '../live-stream/persistentLiveStreamSelection';
import { useAssignedStreamDevices } from '../live-stream/useAssignedStreamDevices';
import { desktopStreamTransitionName } from '../multi-chat/chatPresentationTransition';
import { desktopStreamForTarget } from '../live-stream/hostDesktopStream';
import { openStreamAuditTarget } from '../multi-chat/streamAuditNavigation';
import { openRegisteredDeviceStream } from '../live-stream/registeredDeviceStreamNavigation';
import { ChatInputPanel } from '../shared/ChatInputPanel';
import { NewChatProjectCard } from '../new-chat/NewChatProjectCard';
import { useNewChatProjectDirectory } from '../new-chat/useNewChatProjectDirectory';
import { useOpenWindowedChat } from '../new-chat/WindowedChatButton';
import { useWebChatDockStore, type MiniChatDescriptor } from '../../../stores/webChatDockStore';
import { ChatModelPicker, saveChatModelSelection, type ChatModelPickerProps } from '../shared/ChatModelPicker';
import { TaskReassignForm } from '../../tasks/TaskReassignForm';
import {
  SKETCH_APP_ICON,
  SKETCH_APP_ID,
  SKETCH_APP_NAME,
  SKETCH_WINDOW_NAME,
} from '../sketch/sketchConstants';
import { TextChatTimeline } from '../text/TextChatTimeline';
import { resolvePendingApprovalRequest, resolvePendingToolReason } from '../utils/toolReason';
import { StreamAuditDialog } from './StreamAuditDialog';
import { ChatAutopilotConfirmDialog } from './ChatAutopilotConfirmDialog';
import { ChatDeleteDialog } from './ChatDeleteDialog';
import { ChatReasoningDialogs } from './ChatReasoningDialogs';
import { ChatRenameDialog } from './ChatRenameDialog';
import { ChatSettingsDialogPortal } from './ChatSettingsDialogPortal';
import { ChatToolApprovalDialog } from './ChatToolApprovalDialog';
import { ApprovalCard } from '../../approvals/ApprovalCard';
import { OtherChatRequests } from '../../approvals/OtherChatRequests';
import { MobileApprovalResourceIntent } from './MobileApprovalResourceIntent';
import { DesktopChatHeader } from './DesktopChatHeader';
import { FilePreviewDialog } from './FilePreviewDialog';
import { ProviderQuotaDialog } from './ProviderQuotaDialog';
import { TerminalMirroringDialog } from './TerminalMirroringDialog';
import {
  LIVE_STREAM_HYDRATION_TAIL,
  OLDER_SESSION_HISTORY_PAGE_SIZE,
  STREAM_RECOVERY_RETRY_MS,
  STREAM_STALE_BASE_MS,
  STREAM_STALE_WHILE_RECONNECTING_MS,
  STREAM_STALE_WITH_TEXT_MS,
  type SessionContextSnapshot,
  type SessionEvent,
  type StreamEvent,
  ensureClientMessageId,
  ensureDate,

  getConversationHistoryHydrationSignature,
  hasAssistantThoughtAfterLastUser,
  hasPersistedPendingApproval,
  isAuthErrorMessage,
  isConversationHistoryFullyHydrated,
  logRecentChatDebug,
  normalizeConversationToolExecutions,
  queuedTodoRefreshCache,
  queuedTodoRefreshInflight,
  releaseApprovalRunStateIfInactive,
  resolveSessionIdForRef,
  serializeEvent,
  toAgentSummary,
} from './chatDialogStateHelpers';
import { stripSystemPromptPrefix } from './chatDialogStateText';
import {
  canQueueActiveFollowUp,
  canSendChatMessage,
  hasActiveToolExecution,
  prepareChatSend,
  sendAutoLaunchMessage,
} from './chatInputRuntimeState';
import { useChatSettingsStore } from './chatSettingsStore';
import {
  type ChatStreamEventEnvelope,
  createChatStreamEventQueue,
  useChatStreamEventSubscription,
} from './chatStreamEventQueue';
import { resolveDesktopStreamPanePercent } from './publicStreamLayout';
import { resolveChatVoiceSessionScope } from './resolveChatVoiceSessionScope';
import {
  resolveChatDialogDeviceId,
  resolveSessionActionDeviceId,
} from './resolveSessionActionDeviceId';
import { canReplyToNativeInput as supportsNativeChatReply, getPendingNativeInput, NativeInputClosedError, submitNativeInputAnswer } from '../nativeUserInputReply';
import { NativeUserInputScopeContext } from '../NativeUserInputResource';
import type {
  AttachmentPayload,
  ChatAgentSummary,
  ChatDialogProps,
  StreamPreferences,
} from './types';
import { useAutoApproveHandler, useAutoApproveSync } from './useAutoApproveHandler';
import { useChatDialogExamplePhrases } from './useChatDialogExamplePhrases';
import { useChatDialogLiveStreamsView } from './useChatDialogLiveStreamsView';
import { useChatDialogOpenHydration } from './useChatDialogOpenHydration';
import { useChatDialogSessionContext } from './useChatDialogSessionContext';
import { useChatDialogViewState } from './useChatDialogViewState';
import { useChatInput } from './useChatInput';
import { useChatInputActions, useChatInputRuntimeState } from './useChatInputActions';
import {
  useChatAudioControls,
  useChatHeaderActions,
  useChatSessionControls,
  useChatSettingsVoiceControls,
  useChatVoiceControls,
} from './useChatSessionControls';
import { useChatSessionEventCache } from './useChatSessionEventCache';
import { useChatTitleRename } from './useChatTitleRename';
import { TaskReviewCompletion } from '../../tasks/TaskReviewCompletion';
import { hasReviewableTodos } from '../../tasks/taskStatus';
import { taskActionClass, useTaskMoreActions } from '../../notifications/TaskMoreActions';
import { useUpdateTask } from '../../../hooks/useTasks';
import { readFreshReviewTodos, useChatTodo } from './useChatTodo';
import { useDialogState } from './useDialogState';
import { useLiveStreamEnvelopeEvents } from './useLiveStreamEnvelopeEvents';
import { useLiveStreamUI } from './useLiveStreamUI';
import {
  getVisibleCollapsedStreams,
  isFreshPublicVisualStream,
  resolveCollapsedPreviewClickAction,
  shouldAllowPublicSidebarStreamPane,
  shouldOpenCollapsedPreviewHistory,
  shouldUseMobileFullscreenStreamLayout,
} from './useLiveStreamUIHelpers';
import { useLiveStreams } from './useLiveStreams';
import { bindChatTiming, finishChatTiming, startChatTiming } from '../../../utils/operationsTiming';
import { useMessageStreamEvents } from './useMessageStreamEvents';
import { type ProviderErrorStreamEvent, useProviderErrorEvents } from './useProviderErrorEvents';
import { useProviderQuotaDialogSync } from './useProviderQuotaDialogSync';
import { useRejectReasonDialog } from './useRejectReasonDialog';
import { useRemoteUiBridgeEvents } from './useRemoteUiBridgeEvents';
import { useSessionActions } from './useSessionActions';
import { useSessionConfigSummary } from './useSessionConfigSummary';
import { useSessionEventProcessor } from './useSessionEventProcessor';
import { useHandoffHistory } from './useHandoffHistory';
import { defaultHistoryPaginationState, useSessionHistory } from './useSessionHistory';
import { useSessionLifecycle } from './useSessionLifecycle';
import { useSessionPreludeEvents } from './useSessionPreludeEvents';
import { useSessionProfiles } from './useSessionProfiles';
import { useSessionTerminationEvents } from './useSessionTerminationEvents';
import {
  buildPendingApprovalFromToolStart,
  isStalePendingApprovalError,
  resolveToolApprovalSignal,
  shouldQueueTextInputForPendingApproval,
} from './useToolApproval';
import { useToolApprovalUI } from './useToolApprovalUI';
import { useToolApprovals } from './useToolApprovals';
import { useToolStateEvents } from './useToolStateEvents';
import { useToolSummary } from './useToolSummary';
import { useToolTimelineEvents } from './useToolTimelineEvents';
import { isLegacyDuplicateVoiceTranscript } from './voiceTranscriptFilter';

function TodoTaskActions(props: Parameters<typeof useTaskMoreActions>[0]) {
  const { trigger, panel } = useTaskMoreActions(props);
  return <>{trigger}{panel}</>;
}
function ClosedTodoTaskActions({ status, taskId, employeeId, deviceId, sessionId, onReopened }: {
  status: 'completed' | 'cancelled';
  taskId: string;
  employeeId: string;
  deviceId?: string;
  sessionId: string;
  onReopened: (task: PersistedTaskPresentationMetadata) => void;
}) {
  const updateTask = useUpdateTask(deviceId ? { deviceId, employeeId } : undefined);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span className="text-[var(--aglit-color-secondary)]">
          Task status: <strong>{status === 'cancelled' ? 'Cancelled' : 'Completed'}</strong>
        </span>
        <button
          type="button"
          className={taskActionClass}
          disabled={updateTask.isPending || updateTask.isSuccess}
          onClick={() => updateTask.mutate({ taskId, employeeId, deviceId, sessionId, updates: { status: 'active' } }, {
            onSuccess: task => onReopened(readPersistedTaskPresentationMetadata(task)),
          })}
        >
          {updateTask.isPending ? 'Reopening…' : 'Reopen task'}
        </button>
      </div>
      {updateTask.error && <p role="alert" className="text-xs text-[var(--aglit-color-danger)]">{updateTask.error.message}</p>}
    </div>
  );
}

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
    void bridge.openComputer!().catch(error => console.warn('[ChatDialog] Failed to open native computer:', error));
  });
  return true;
}

const EMPTY_AVAILABLE_TOOLS_BY_ID = new Map<string, MCPTool>();

const isElectronDesktopShell = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI);

const AUTO_APPROVE_TOUCH_ID_TTL_MS = 30000;
// All chat surfaces retain continuous voice; each runtime owns its audio transport.
const CHAT_VOICE_MODE_ENABLED: boolean = true;

const DEFAULT_FORMAT_TIMESTAMP = (value: Date | string): string => {
  try {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      return String(value);
    }
    return date.toLocaleString();
  } catch {
    return String(value);
  }
};

const EXCALIDRAW_ATTACHMENT_MIME = 'application/vnd.excalidraw+json';
const PUBLIC_CHAT_SIDEBAR_MIN_WIDTH_PX = 430;
const PUBLIC_CHAT_MOBILE_LANDSCAPE_MIN_WIDTH_PX = 260;
const PUBLIC_CHAT_SPLIT_MIN_SCREEN_WIDTH_PX = 1024;
const PUBLIC_CHAT_DESKTOP_STREAM_BASIS_PERCENT = 72;
const PUBLIC_CHAT_DESKTOP_STREAM_MIN_PERCENT = 48;
const PUBLIC_CHAT_DESKTOP_STREAM_MAX_PERCENT = 70;
const PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX = 28;
const PUBLIC_CHAT_MOBILE_LANDSCAPE_MIN_SCREEN_WIDTH_PX = 640;
const PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_BASIS_PERCENT = 64;
const PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_MIN_PERCENT = 40;
const PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_MAX_PERCENT = 78;
const getViewportDimensions = (): { width: number; height: number } => {
  if (typeof window === 'undefined') {
    return { width: 0, height: 0 };
  }
  const viewport = window.visualViewport;
  return {
    width: Math.round(viewport?.width ?? window.innerWidth),
    height: Math.round(viewport?.height ?? window.innerHeight),
  };
};
const normalizeTextChatFillerPhrase = (phrase: string): string => {
  const trimmed = phrase.trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.endsWith('...')) {
    return trimmed;
  }
  const withoutTerminalPunctuation = trimmed.replace(/[.!?]+$/, '').trim();
  if (!withoutTerminalPunctuation) {
    return '...';
  }
  return `${withoutTerminalPunctuation}...`;
};

const areEquivalentTextChatFillerPhrases = (left: string, right: string): boolean =>
  normalizeTextChatFillerPhrase(left) === normalizeTextChatFillerPhrase(right);

const toTimestamp = (value: unknown): number | null => {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
};

function EmptyWindowControls({ chat, model, folder, disabled }: {
  chat: MiniChatDescriptor; model: ChatModelPickerProps; folder?: string | null; disabled: boolean;
}) {
  const account = useWebChatDockStore(state => state.accountScopeKey);
  const { openChatFor, busy } = useOpenWindowedChat();
  const { employeeId, deviceId } = chat;
  const scope = JSON.stringify([account, deviceId ?? 'local', employeeId, employeeId]);
  const [, select, projects, error, , , , , , catalog] = useNewChatProjectDirectory(scope, {
    employeeId, deviceId,
    onPickedPath: path => {
      if (!disabled) void openChatFor(employeeId, deviceId, chat.participants[0]?.name, chat, path, model.value);
    },
  });
  return <div className="flex min-w-0 items-center justify-between gap-1 pb-1">
    <div className="min-w-0">
      <NewChatProjectCard employeeId={employeeId} deviceId={deviceId ?? undefined}
        value={folder ?? null} projects={projects} catalog={catalog} preferenceError={error}
        disabled={disabled || busy} onSelect={select} onOpenChange={ignorePickerChange} />
    </div>
    <ChatModelPicker {...model} disabled={model.disabled || busy} compact />
  </div>;
}
const ignorePickerChange = () => {};

const normalizeNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const isSketchAttachmentPayload = (
  attachment: Pick<AttachmentPayload, 'appId' | 'mimeType'>
): boolean => {
  const appId = normalizeNonEmptyString(attachment.appId)?.toLowerCase();
  if (appId === SKETCH_APP_ID) {
    return true;
  }
  const mimeType = normalizeNonEmptyString(attachment.mimeType)?.toLowerCase();
  return mimeType === EXCALIDRAW_ATTACHMENT_MIME;
};

const resolveSketchCanvasId = (
  attachment: Pick<AttachmentPayload, 'windowId' | 'name'>
): string => {
  const windowId = normalizeNonEmptyString(attachment.windowId);
  if (windowId) {
    return windowId;
  }
  const name = normalizeNonEmptyString(attachment.name);
  if (name) {
    const withoutExtension = name.replace(/\.[a-z0-9]+$/i, '').trim();
    if (withoutExtension.length > 0) {
      return withoutExtension;
    }
  }
  return `sketch-${Date.now().toString(36)}`;
};

const resolveAttachmentAnalyticsType = (
  attachment: Pick<AttachmentPayload, 'appId' | 'mimeType'>
): 'file' | 'image' | 'camera' | 'audio' | 'video' | 'sketch' => {
  if (isSketchAttachmentPayload(attachment)) {
    return 'sketch';
  }
  const appId = normalizeNonEmptyString(attachment.appId)?.toLowerCase();
  if (appId === 'camera') {
    return 'camera';
  }
  if (appId === 'microphone') {
    return 'audio';
  }
  if (appId === 'camera-video') {
    return 'video';
  }
  const mimeType = normalizeNonEmptyString(attachment.mimeType)?.toLowerCase();
  if (mimeType?.startsWith('image/')) {
    return 'image';
  }
  if (mimeType?.startsWith('audio/')) {
    return 'audio';
  }
  if (mimeType?.startsWith('video/')) {
    return 'video';
  }
  return 'file';
};

const EARLY_ENDPOINT_DEBOUNCE_MS = 150;
const EARLY_ENDPOINT_MIN_CHARS = 3;
const EARLY_ENDPOINT_SHORT_WORDS = 1;
const EARLY_ENDPOINT_MAX_SHORT_CHARS = 12;
const normalizeSpokenText = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^\w\s]/g, '') // Strip punctuation
    .replace(/\s+/g, ' ')
    .trim();

const shouldEndpointPartial = (value: string): boolean => {
  const trimmed = value.trim();
  if (trimmed.length < EARLY_ENDPOINT_MIN_CHARS) {
    return false;
  }
  if (/[.!?]\s*$/.test(trimmed)) {
    return true;
  }
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (
    words.length <= EARLY_ENDPOINT_SHORT_WORDS &&
    trimmed.length <= EARLY_ENDPOINT_MAX_SHORT_CHARS
  ) {
    return true;
  }
  return false;
};

function createPlaceholderSession({
  employeeId,
  agentName,
}: {
  employeeId: string;
  agentName: string;
}): SessionConversation {
  const timestamp = new Date();
  return {
    id: `pending-session-${employeeId}`,
    employeeId,
    agentName,
    sessionPath: '',
    startTime: timestamp,
    lastActivity: timestamp,
    title: '',
    messages: [],
    toolExecutions: [],
    sessionContext: {
      providerSettings: undefined,
    },
    pausedAction: null,
  };
}

const NO_SEEDED_EXAMPLE_PHRASES: string[] = [];

// Display acknowledges and clears the server copy. Expanding a dock chat mounts a
// different dialog, so keep the current turn's replies in memory across that switch.
const displayedSuggestionsByChat = new Map<string, { revision: string; phrases: readonly string[] }>();

export const ChatDialog = memo(function ChatDialog(props: ChatDialogProps) {
  const {
    allowSessionActions = true,
    messagePlaceholder,
    isOpen,
    employeeId,
    deviceId = null,
    mode = 'text',
    windowed = false,
    useOverlayChrome = false,
    useCardChrome = true,
    layout = 'desktop',
    allowAgentNavigation = true,
    headerVariant = 'default',
    suppressHeaderBorder = false,
    onBack,
    containerClassName = '',
    onSessionIdChange,
    hideHeader = false,
    headerOverride,
    sessionId: routeSessionId = null,
    initialSession = null,
    onChatDeleted,
    summonMessage,
    summonedViaWakeWord = false,
    wakeWords: wakeWordsProp,
    onModeChange,
    initialActiveStreamId = null,
    publicStreamSessionId = null,
    suppressPublicStreamPane = false,
    onRequestStreamSelect,
    preserveLiveStreamOnPresentationChange = false,
    voiceInputModeOverride,
    allowAppCapture,
    allowCameraCapture,
    allowAudioCapture,
    allowVideoCapture,
    allowSketchCapture,
    initialAutopilotEnabled = false,
  } = props;
  const isPublicLayout = layout === 'public';
  const isRemoteScopedPublicLayout = isPublicLayout && isRemoteScopedLocation();
  const isMiniChatDialog = containerClassName.includes('aglit-web-mini-chat-dialog');
  const suppressPublicStreamPaneResolved =
    suppressPublicStreamPane ||
    containerClassName.includes('aglit-new-chat-embedded-chat') ||
    isMiniChatDialog;
  const routeRemoteScopedState =
    typeof window !== 'undefined' ? getRemoteRouteState(window.location.pathname) : null;
  const routeRemoteScopedSurface = routeRemoteScopedState?.page ?? null;
  const routePathSessionId = routeRemoteScopedState?.sessionId ?? null;
  const routeHasExistingChatSession =
    routeRemoteScopedSurface === 'chat' &&
    typeof routePathSessionId === 'string' &&
    routePathSessionId.trim().length > 0 &&
    !routePathSessionId.trim().startsWith('pending-session-');
  const remoteScopedSurface =
    routeHasExistingChatSession || props.initialRemoteSurface === undefined
      ? routeRemoteScopedSurface
      : props.initialRemoteSurface;
  const isRemoteScopedWorkspaceChatSurface =
    isRemoteScopedPublicLayout &&
    (remoteScopedSurface === 'chat' || remoteScopedSurface === 'new-chat');
  const isRemoteScopedWorkspaceComputerSurface =
    isRemoteScopedPublicLayout && remoteScopedSurface === 'computer';
  const isRemoteScopedWorkspaceTerminalSurface =
    isRemoteScopedPublicLayout && remoteScopedSurface === 'terminal';
  const isRemoteScopedWorkspaceFileEditorSurface =
    isRemoteScopedPublicLayout && remoteScopedSurface === 'file-editor';
  const isRemoteScopedWorkspaceStreamSurface =
    isRemoteScopedWorkspaceComputerSurface ||
    isRemoteScopedWorkspaceTerminalSurface ||
    isRemoteScopedWorkspaceFileEditorSurface;
  const normalizedLayoutRouteSessionId =
    typeof routeSessionId === 'string' && routeSessionId.trim().length > 0
      ? routeSessionId.trim()
      : typeof routePathSessionId === 'string'
        ? routePathSessionId.trim()
        : '';
  const isExistingRouteChatSession =
    normalizedLayoutRouteSessionId.length > 0 &&
    !normalizedLayoutRouteSessionId.startsWith('pending-session-');
  const shouldSuppressInlineRemoteStreamPaneForChat =
    isRemoteScopedWorkspaceChatSurface &&
    remoteScopedSurface === 'chat' &&
    mode !== 'voice' &&
    !isExistingRouteChatSession;
  const enableInlineRemoteStreamLayout =
    isPublicLayout &&
    !suppressPublicStreamPaneResolved &&
    !shouldSuppressInlineRemoteStreamPaneForChat &&
    (!isRemoteScopedPublicLayout ||
      isRemoteScopedWorkspaceChatSurface ||
      isRemoteScopedWorkspaceStreamSurface);
  const isSplitLayoutEnabled =
    !suppressPublicStreamPaneResolved && (windowed || enableInlineRemoteStreamLayout);
  const isMobileEmbeddedPublicChat = isPublicLayout && detectMobileEmbed();
  const isMobileLandscapeViewport = useCallback(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    const orientationType = window.screen?.orientation?.type;
    const screenWidth = window.screen?.width ?? 0;
    const screenHeight = window.screen?.height ?? 0;
    const layoutWidth = Math.round(window.innerWidth || screenWidth);
    const isStableLandscape = orientationType
      ? orientationType.startsWith('landscape')
      : screenWidth > screenHeight;
    return (
      isMobileEmbeddedPublicChat &&
      isStableLandscape &&
      layoutWidth >= PUBLIC_CHAT_MOBILE_LANDSCAPE_MIN_SCREEN_WIDTH_PX
    );
  }, [isMobileEmbeddedPublicChat]);
  const [isSplitWideViewport, setIsSplitWideViewport] = useState(() =>
    typeof window === 'undefined'
      ? true
      : getViewportDimensions().width >= PUBLIC_CHAT_SPLIT_MIN_SCREEN_WIDTH_PX ||
        (!isExistingRouteChatSession && isMobileLandscapeViewport())
  );
  const [isMobileLandscapeSplitViewport, setIsMobileLandscapeSplitViewport] = useState(
    () => !isExistingRouteChatSession && isMobileLandscapeViewport()
  );
  const [isSplitStreamPaneCollapsed, setIsSplitStreamPaneCollapsed] = useState(false);
  const [filePreviewStream, setFilePreviewStream] = useState<LiveStream | null>(null);
  const [activityDialogStream, setActivityDialogStream] = useState<LiveStream | null>(null);
  const [thumbnailTerminalSession, setThumbnailTerminalSession] =
    useState<TerminalSessionDescriptor | null>(null);
  const remoteRouteDeviceId = useRemoteRouteStore(state => state.deviceId);
  const effectiveRemoteDeviceId = resolveChatDialogDeviceId(
    deviceId,
    remoteRouteDeviceId,
    isMiniChatDialog || isExistingRouteChatSession
  );
  const effectiveRemoteDevice = useRemoteBootstrapStore(state =>
    state.remoteHeaderDevices.find(device => device.deviceId === effectiveRemoteDeviceId)
  );
  const effectiveRemoteDesktopPreviewSrc = useRemoteBootstrapStore(state => {
    if (!state.remoteAccountLabel || !effectiveRemoteDeviceId) return null;
    const device = state.remoteHeaderDevices.find(device => device.deviceId === effectiveRemoteDeviceId);
    return device ? resolveEmployeeDesktopPreview(device).src : null;
  });
  const pushRemoteRoute = useRemoteRouteStore(state => state.pushRoute);
  const routeRemoteSurfaceChatOpen = useRemoteRouteStore(state => state.remoteSurfaceChatOpen);
  const setRouteRemoteSurfaceChatOpen = useRemoteRouteStore(
    state => state.setRemoteSurfaceChatOpen
  );
  const [localRemoteSurfaceChatOpen, setLocalRemoteSurfaceChatOpen] = useState(false);
  const isRemoteSurfaceChatOpen = isRemoteScopedWorkspaceStreamSurface
    ? routeRemoteSurfaceChatOpen
    : localRemoteSurfaceChatOpen;
  const setIsRemoteSurfaceChatOpen = useCallback(
    (nextOpenOrUpdater: boolean | ((open: boolean) => boolean)) => {
      if (isRemoteScopedWorkspaceStreamSurface) {
        const currentOpen = useRemoteRouteStore.getState().remoteSurfaceChatOpen;
        const nextOpen =
          typeof nextOpenOrUpdater === 'function'
            ? nextOpenOrUpdater(currentOpen)
            : nextOpenOrUpdater;
        setRouteRemoteSurfaceChatOpen(nextOpen);
        return;
      }
      setLocalRemoteSurfaceChatOpen(nextOpenOrUpdater);
    },
    [isRemoteScopedWorkspaceStreamSurface, setRouteRemoteSurfaceChatOpen]
  );
  const [mobileLandscapeStreamPercent, setMobileLandscapeStreamPercent] = useState(
    PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_BASIS_PERCENT
  );
  const [desktopStreamPercent, setDesktopStreamPercent] = useState(
    PUBLIC_CHAT_DESKTOP_STREAM_BASIS_PERCENT
  );
  const publicSplitLayoutRef = useRef<HTMLDivElement | null>(null);
  const [publicSplitLayoutWidth, setPublicSplitLayoutWidth] = useState<number | null>(null);
  const effectiveMobileLandscapeStreamPercent = useMemo(() => {
    if (!isMobileLandscapeSplitViewport || typeof window === 'undefined') {
      return mobileLandscapeStreamPercent;
    }
    const { width } = getViewportDimensions();
    return resolveDesktopStreamPanePercent({
      requestedPercent: mobileLandscapeStreamPercent,
      viewportWidth: width,
      minStreamPercent: PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_MIN_PERCENT,
      maxStreamPercent: PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_MAX_PERCENT,
      minChatWidth: PUBLIC_CHAT_MOBILE_LANDSCAPE_MIN_WIDTH_PX,
      gutterWidth: PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX,
    });
  }, [isMobileLandscapeSplitViewport, mobileLandscapeStreamPercent]);
  const effectiveDesktopStreamPercent = useMemo(() => {
    if (isMobileLandscapeSplitViewport || typeof window === 'undefined') {
      return desktopStreamPercent;
    }
    const { width: viewportWidth } = getViewportDimensions();
    return resolveDesktopStreamPanePercent({
      requestedPercent: desktopStreamPercent,
      viewportWidth: publicSplitLayoutWidth ?? viewportWidth,
      minStreamPercent: PUBLIC_CHAT_DESKTOP_STREAM_MIN_PERCENT,
      maxStreamPercent: PUBLIC_CHAT_DESKTOP_STREAM_MAX_PERCENT,
      minChatWidth: PUBLIC_CHAT_SIDEBAR_MIN_WIDTH_PX,
      gutterWidth: PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX,
    });
  }, [desktopStreamPercent, isMobileLandscapeSplitViewport, publicSplitLayoutWidth]);
  const isDesktopSplitLayout = isSplitLayoutEnabled && isSplitWideViewport;
  const isCompactPublicViewport = isPublicLayout && !isSplitWideViewport;
  const shouldUseDesktopSplitLayout = isDesktopSplitLayout && !isSplitStreamPaneCollapsed;
  const shouldKeepPrimaryStreamClosedByDefault =
    isMobileEmbeddedPublicChat && !isMobileLandscapeSplitViewport;
  const enablePublicDesktopAutostart =
    enableInlineRemoteStreamLayout && !shouldKeepPrimaryStreamClosedByDefault;
  const useUniversalWindowedSizing = windowed || isPublicLayout;
  const hidePrewarmGreeting = Boolean(summonedViaWakeWord || summonMessage);
  const resolvedVoiceInputMode = CHAT_VOICE_MODE_ENABLED
    ? (voiceInputModeOverride ?? (mode === 'voice' || windowed ? 'voice' : 'dictation'))
    : 'dictation';
  const resolvedAllowAppCapture = allowAppCapture ?? true;
  const resolvedAllowCameraCapture = allowCameraCapture ?? true;
  const resolvedAllowAudioCapture = allowAudioCapture ?? true;
  const resolvedAllowVideoCapture = allowVideoCapture ?? true;
  const resolvedAllowSketchCapture = allowSketchCapture ?? true;
  const { t } = useTypedTranslation();

  useEffect(() => {
    if (
      !isRemoteScopedWorkspaceStreamSurface ||
      !shouldKeepPrimaryStreamClosedByDefault ||
      isRemoteSurfaceChatOpen
    ) {
      return;
    }
    setIsRemoteSurfaceChatOpen(true);
  }, [
    isRemoteScopedWorkspaceStreamSurface,
    isRemoteSurfaceChatOpen,
    setIsRemoteSurfaceChatOpen,
    shouldKeepPrimaryStreamClosedByDefault,
  ]);

  useEffect(() => {
    if (!isSplitLayoutEnabled || typeof window === 'undefined') {
      return;
    }
    const updateViewportState = () => {
      const { width } = getViewportDimensions();
      const nextMobileLandscape = !isExistingRouteChatSession && isMobileLandscapeViewport();
      setIsMobileLandscapeSplitViewport(nextMobileLandscape);
      setIsSplitWideViewport(width >= PUBLIC_CHAT_SPLIT_MIN_SCREEN_WIDTH_PX || nextMobileLandscape);
    };
    const handleOrientationChange = () => {
      updateViewportState();
      window.setTimeout(updateViewportState, 120);
    };
    updateViewportState();
    window.addEventListener('resize', updateViewportState);
    window.addEventListener('orientationchange', handleOrientationChange);
    window.visualViewport?.addEventListener('resize', updateViewportState);
    return () => {
      window.removeEventListener('resize', updateViewportState);
      window.removeEventListener('orientationchange', handleOrientationChange);
      window.visualViewport?.removeEventListener('resize', updateViewportState);
    };
  }, [isExistingRouteChatSession, isMobileLandscapeViewport, isSplitLayoutEnabled]);

  useEffect(() => {
    if (isDesktopSplitLayout) {
      return;
    }
    setIsSplitStreamPaneCollapsed(false);
  }, [isDesktopSplitLayout]);

  useEffect(() => {
    if (!isRemoteScopedWorkspaceStreamSurface) {
      setIsRemoteSurfaceChatOpen(false);
    }
  }, [isRemoteScopedWorkspaceStreamSurface]);

  useEffect(() => {
    if (!isMobileLandscapeSplitViewport) {
      setMobileLandscapeStreamPercent(PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_BASIS_PERCENT);
    }
  }, [isMobileLandscapeSplitViewport]);

  const handleMobileSplitResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (!isMobileLandscapeSplitViewport || typeof window === 'undefined') {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      const startX = event.clientX;
      const startPercent = effectiveMobileLandscapeStreamPercent;
      const { width } = getViewportDimensions();
      const viewportWidth = Math.max(width, 1);
      const maxStreamPercent = resolveDesktopStreamPanePercent({
        requestedPercent: PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_MAX_PERCENT,
        viewportWidth,
        minStreamPercent: PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_MIN_PERCENT,
        maxStreamPercent: PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_MAX_PERCENT,
        minChatWidth: PUBLIC_CHAT_MOBILE_LANDSCAPE_MIN_WIDTH_PX,
        gutterWidth: PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX,
      });

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const deltaPercent = ((moveEvent.clientX - startX) / viewportWidth) * 100;
        const nextPercent = Math.min(
          maxStreamPercent,
          Math.max(PUBLIC_CHAT_MOBILE_LANDSCAPE_STREAM_MIN_PERCENT, startPercent + deltaPercent)
        );
        setMobileLandscapeStreamPercent(nextPercent);
      };

      const removeListeners = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', removeListeners);
        window.removeEventListener('pointercancel', removeListeners);
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', removeListeners, { once: true });
      window.addEventListener('pointercancel', removeListeners, { once: true });
    },
    [effectiveMobileLandscapeStreamPercent, isMobileLandscapeSplitViewport]
  );

  const handleDesktopSplitResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (isMobileLandscapeSplitViewport || typeof window === 'undefined') {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      const startX = event.clientX;
      const startPercent = desktopStreamPercent;
      const { width: fallbackWidth } = getViewportDimensions();
      const layoutWidth = Math.max(publicSplitLayoutWidth ?? fallbackWidth, 1);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const deltaPercent = ((moveEvent.clientX - startX) / layoutWidth) * 100;
        const nextPercent = resolveDesktopStreamPanePercent({
          requestedPercent: startPercent + deltaPercent,
          viewportWidth: layoutWidth,
          minStreamPercent: PUBLIC_CHAT_DESKTOP_STREAM_MIN_PERCENT,
          maxStreamPercent: PUBLIC_CHAT_DESKTOP_STREAM_MAX_PERCENT,
          minChatWidth: PUBLIC_CHAT_SIDEBAR_MIN_WIDTH_PX,
          gutterWidth: PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX,
        });
        setDesktopStreamPercent(nextPercent);
      };

      const removeListeners = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', removeListeners);
        window.removeEventListener('pointercancel', removeListeners);
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', removeListeners, { once: true });
      window.addEventListener('pointercancel', removeListeners, { once: true });
    },
    [desktopStreamPercent, isMobileLandscapeSplitViewport, publicSplitLayoutWidth]
  );

  const setCurrentView = usePageStore(state => state.setCurrentView);
  const { error: showError, info: showInfo } = useToast();
  const biometricToolApprovalEnabled = useProviderSettingsStore(
    state => state.biometricToolApprovalEnabled
  );
  const [autoApproveTools, setAutoApproveTools] = useState(() => {
    const initialSessionAutoApprove = initialSession?.sessionContext?.autoApproveTools;
    if (typeof initialSessionAutoApprove === 'boolean') {
      return initialSessionAutoApprove;
    }
    return initialAutopilotEnabled === true;
  });
  const followUpReceivedAtRef = useRef<Record<string, number>>({});
  const lastProviderErrorSignatureRef = useRef<Record<string, string>>({});
  const compareTextChatFillerPhrases = useCallback(
    (current: string | null | undefined, marker: string | null | undefined) =>
      areEquivalentTextChatFillerPhrases(current ?? '', marker ?? ''),
    []
  );
  const viewState = useChatDialogViewState({
    autoLaunch: props.autoLaunch ?? false,
    initialMessage: props.initialMessage ?? '',
    sessionId: routeSessionId,
    initialSession: props.initialSession ?? null,
    forkSessionId: props.forkSessionId ?? null,
    sessionContext: props.sessionContext ?? null,
    employeeId,
    deviceId: effectiveRemoteDeviceId,
    autoApproveToolsOverride: autoApproveTools,
    areEquivalentTextChatFillerPhrases: compareTextChatFillerPhrases,
  });
  const {
    message,
    setMessage,
    loading,
    setLoading,
    normalizeSessionId,
    sessionId,
    setSessionId,
    sessionIdRef,
    currentSession,
    setCurrentSession,
    providerQuotaDialog,
    setProviderQuotaDialog,
    providerQuotaDialogOpen,
    setProviderQuotaDialogOpen,
    lastQuotaDialogSignatureRef,
    dismissProviderQuotaDialog,
    openProviderQuotaDialog,
    normalizedSessionContext,
    forkedFromSessionId,
    setForkedFromSessionId,
    streamingOutput,
    setStreamingOutput,
    setSlowTextFillerText,
    streamingBufferRef,
    streamingOutputRef,
    streamingThrottleRef,
    syntheticFillerTextRef,
    setSlowTextFillerPending,
    isSyntheticFillerOutput,
    clearSlowTextFillers,
    streamHealthTick,
    setStreamHealthTick,
    activeSessionsConnectionState,
    isConnectionDegraded,
    pendingToolApproval,
    setPendingToolApproval,
    resolvedApprovalVersion,
    rememberResolvedApproval,
    wasResolvedApproval,
    locallyAborted,
    setLocallyAborted,
    awaitingUserMessage,
    setAwaitingUserMessage,
    errorBanner,
    setErrorBanner,
    approvingToolId,
    setApprovingToolId,
    rejectingToolId,
    setRejectingToolId,
    queuedMessages,
    setQueuedMessages,
    setQueuedPendingCount,
    queueSubmitting,
    setQueueSubmitting,
    sessionEndedRef,
    endedSessionIdRef,
    initialMessageRef,
    autoLaunchTriggeredRef,
    previousIsOpenRef,
    sessionResetOpenRef,
    hydratedSessionsRef,
    historyPaginationBySession,
    setHistoryPaginationBySession,
    activeStreamIdRef,
    activeStreamControllerRef,
    sessionStreamRecoveryAttemptAtRef,
    retryBackoffSessionsRef,
    approvalTimeoutRef,
    lastToolApprovalAuthAtRef,
    isSendingRef,
    forkHydratedRef,
    hydratingSession,
    setHydratingSession,
    stopLatchActive,
    setStopLatchActive,
    clearStopLatch,
    activateStopLatch,
    stopLatchTimerRef,
    stopLatchExpiresAtRef,
    liveStreamHydrationStateRef,
    updateToolExecutionRecord,
    showToolApprovalNotification,
    handleApproveToolRef,
    handleStreamRef,
  } = viewState;
  const onClose = props.onClose;
  const streamPreferencesOverride = props.streamPreferencesOverride;
  const agentConfigOverride = props.agentConfigOverride ?? null;
  const sessionApiConfig = props.sessionApiConfig;
  const forkSessionId = props.forkSessionId ?? null;
  useEffect(() => {
    if (!isOpen) {
      sessionResetOpenRef.current = false;
      return;
    }
    if (sessionResetOpenRef.current) {
      return;
    }
    sessionResetOpenRef.current = true;

    if (initialSession?.id || forkSessionId || props.sessionId) {
      return;
    }

    sessionIdRef.current = null;
    if (sessionId !== null) {
      setSessionId(null);
    }
    if (currentSession) {
      setCurrentSession(null);
    }
    setStreamingOutput('');
    syntheticFillerTextRef.current = null;
    streamingBufferRef.current = '';
    if (streamingThrottleRef.current) {
      clearTimeout(streamingThrottleRef.current);
      streamingThrottleRef.current = null;
    }
    setPendingToolApproval(null);
    setApprovingToolId(null);
    setRejectingToolId(null);
    setQueuedMessages([]);
    setQueuedPendingCount(0);
    setQueueSubmitting(false);
    setLoading(false);
    clearStopLatch();
    setLocallyAborted(false);
    setAwaitingUserMessage(false);
    setErrorBanner(null);
    setForkedFromSessionId(null);
    forkHydratedRef.current = false;
    sessionEndedRef.current = false;
    endedSessionIdRef.current = null;
    activeStreamIdRef.current = null;
    if (activeStreamControllerRef.current) {
      activeStreamControllerRef.current.abort();
      activeStreamControllerRef.current = null;
    }
  }, [
    clearStopLatch,
    currentSession,
    forkSessionId,
    initialSession?.id,
    isOpen,
    props.sessionId,
    sessionId,
  ]);
  const sessionEventsRef = useRef<Record<string, SessionEvent[]>>({});
  const processedEventCursorsRef = useRef<Record<string, number>>({});
  const liveProcessedEventBufferRef = useRef<Record<string, Set<string>>>({});
  const lastLiveEventSignatureRef = useRef<
    Record<string, { signature: string; timestamp: number }>
  >({});
  const sessionLatencyStatsRef = useRef<
    Record<
      string,
      {
        maxServerToClient: number;
        maxSourceToClient: number;
      }
    >
  >({});
  const routeSessionHydrationRef = useRef<string | null>(null);
  const visibleSessionRecoveryAttemptRef = useRef<Record<string, number>>({});
  const sessionContextRef = useRef<Record<string, SessionContextSnapshot>>({});
  const appliedSnapshotVersionRef = useRef<number | null>(null);
  const pendingClientMessagesRef = useRef<Record<string, SessionMessage[]>>({});
  const awaitingUserMessageRef = useRef<Record<string, boolean>>({});
  const hiddenUntilUserMessageRef = useRef<Record<string, boolean>>({});
  const queuedMessageStartRef = useRef<Record<string, number>>({});
  const queueSubmittingRef = useRef<Record<string, boolean>>({});
  const lastQueuedMessageRef = useRef<Record<string, { message: string; timestamp: number }>>({});
  const hydrateSessionRequestRef = useRef<(targetSessionId: string) => void>(() => {});
  const { updateAwaitingUserMessageState, updateLocalSessionContext, updateLastDialogContent } =
    useChatDialogSessionContext({
      sessionIdRef,
      sessionId,
      currentSession,
      setCurrentSession,
      setLoading,
      setAwaitingUserMessage,
      awaitingUserMessageRef,
      hiddenUntilUserMessageRef,
      sessionContextRef,
    });

  const updateLiveStream = useLiveStreamStore(state => state.updateStream);
  const clearLiveStream = useLiveStreamStore(state => state.clearStream);
  const promoteSketchAttachmentStreams = useCallback(
    (params: {
      attachments?: AttachmentPayload[] | null;
      targetSessionId: string;
      targetEmployeeId: string;
      sourceSessionId?: string | null;
    }) => {
      const { attachments, targetSessionId, targetEmployeeId, sourceSessionId } = params;
      if (!Array.isArray(attachments) || attachments.length === 0) {
        return;
      }

      const targetSession = normalizeNonEmptyString(targetSessionId);
      const targetAgent = normalizeNonEmptyString(targetEmployeeId);
      if (!targetSession || !targetAgent) {
        return;
      }

      const sourceSession = normalizeNonEmptyString(sourceSessionId);
      const storeState = useLiveStreamStore.getState();

      attachments.forEach(attachment => {
        if (!isSketchAttachmentPayload(attachment)) {
          return;
        }

        const suggestedStreamId = normalizeNonEmptyString(attachment.windowId);
        const sourceStream =
          sourceSession && suggestedStreamId
            ? storeState.getStream(sourceSession, suggestedStreamId)
            : null;
        const streamId = suggestedStreamId ?? sourceStream?.streamId ?? `sketch-${targetSession}`;
        const targetStream = storeState.getStream(targetSession, streamId);
        const baseStream = targetStream ?? sourceStream;
        const now = Date.now();

        updateLiveStream(
          targetSession,
          {
            streamId,
            appId: SKETCH_APP_ID,
            appName:
              normalizeNonEmptyString(attachment.appName) ?? baseStream?.appName ?? SKETCH_APP_NAME,
            appIcon:
              normalizeNonEmptyString(attachment.appIcon) ?? baseStream?.appIcon ?? SKETCH_APP_ICON,
            windowId: streamId,
            windowName:
              normalizeNonEmptyString(attachment.windowName) ??
              baseStream?.windowName ??
              SKETCH_WINDOW_NAME,
            sessionId: targetSession,
            employeeId: targetAgent,
            timestamp: now,
            createdAt: baseStream?.createdAt ?? now,
            updatedAt: now,
            status: 'running',
            frames: baseStream?.frames ?? [],
            annotations: baseStream?.annotations ?? [],
          },
          targetAgent
        );

        if (sourceSession && sourceSession !== targetSession) {
          clearLiveStream(sourceSession, streamId);
        }
      });
    },
    [clearLiveStream, updateLiveStream]
  );
  const markSessionEnded = useSessionStreamingStore(state => state.markSessionEnded);
  const markSessionActive = useSessionStreamingStore(state => state.markSessionActive);
  const storeMarkSessionStoppedLocally = useSessionStreamingStore(
    state => state.markSessionStoppedLocally
  );
  const clearPausedAction = useSessionStreamingStore(state => state.clearPausedAction);
  const clearLocalStoppedSession = useSessionStreamingStore(
    state => state.clearLocalStoppedSession
  );
  const normalizedRouteSessionId = normalizeSessionId(routeSessionId);
  const effectiveLiveMapSessionId =
    normalizedRouteSessionId ??
    sessionIdRef.current ??
    sessionId ??
    initialSession?.id ??
    forkSessionId ??
    currentSession?.id ??
    null;
  // The SPA may preserve a live desktop source owned by the previous chat/new-chat presentation.
  // The identifier remains routing context only; the normal authenticated, device-scoped stream
  // APIs still authorize every state/frame/viewer request.
  const publicStreamOnlySessionId = normalizeSessionId(publicStreamSessionId);
  const dockParticipants = effectiveLiveMapSessionId === sessionId && effectiveRemoteDeviceId === deviceId
    ? props.streamParticipants
    : undefined;
  const { participants: fetchedParticipants } = useAssignedStreamDevices({
    enabled: dockParticipants === undefined && isOpen && Boolean(effectiveLiveMapSessionId),
    sessionId: effectiveLiveMapSessionId,
    employeeId,
    deviceId: effectiveRemoteDeviceId,
  });
  const sharedParticipants = dockParticipants ?? fetchedParticipants;
  const liveStreamMapRaw = useLiveStreamStore(state =>
    effectiveLiveMapSessionId ? (state.streams[effectiveLiveMapSessionId] ?? null) : null
  );
  const streamOnlyLiveStreamMapRaw = useLiveStreamStore(state =>
    publicStreamOnlySessionId && publicStreamOnlySessionId !== effectiveLiveMapSessionId
      ? (state.streams[publicStreamOnlySessionId] ?? null)
      : null
  );
  const streamOnlyHasRunningDesktop = Boolean(
    streamOnlyLiveStreamMapRaw &&
    Object.values(streamOnlyLiveStreamMapRaw).some(
      stream => stream.appId === 'desktop' && stream.status === 'running'
    )
  );

  const initialSessionId = initialSession?.id ?? null;
  const storeSessionKey = sessionId ?? initialSessionId ?? forkSessionId ?? null;
  const storeActiveSession = useSessionStreamingStore(state =>
    storeSessionKey ? state.activeSessions[storeSessionKey] : undefined
  );
  const storeHasEndedSession = useSessionStreamingStore(state =>
    Boolean(storeSessionKey && state.endedSessions[storeSessionKey])
  );
  const pendingConversationSessionKey =
    typeof employeeId === 'string' && employeeId.trim().length > 0
      ? `pending-session-${employeeId.trim()}`
      : null;
  const conversationSessionKey =
    sessionId ??
    currentSession?.id ??
    initialSession?.id ??
    forkSessionId ??
    pendingConversationSessionKey;
  const conversationFromStore = useSessionConversationStore(state =>
    conversationSessionKey
      ? effectiveRemoteDeviceId
        ? selectScopedConversation(state.conversations, conversationSessionKey, {
            deviceId: effectiveRemoteDeviceId,
            employeeId,
          })
        : (state.conversations[conversationSessionKey] ?? null)
      : null
  );
  const storeActivityState = deriveSessionActivityState({
    ...storeActiveSession,
    status: storeHasEndedSession ? 'ended' : storeActiveSession?.status,
  });
  const storeSessionEnded = storeActivityState.isEnded;
  const storeSessionStopped = storeActivityState.isStopped;
  const isStoppedSession = storeSessionEnded || storeSessionStopped;
  const wasManuallyStoppedSession = storeSessionStopped;

  useEffect(() => {
    if (!stopLatchActive) {
      return;
    }
    if (storeSessionEnded || storeSessionStopped) {
      clearStopLatch();
    }
  }, [clearStopLatch, stopLatchActive, storeSessionEnded, storeSessionStopped]);

  useEffect(() => {
    if (!stopLatchActive) {
      return;
    }
    if (stopLatchTimerRef.current) {
      return;
    }
    const expiresAt = stopLatchExpiresAtRef.current;
    if (!expiresAt || !Number.isFinite(expiresAt)) {
      clearStopLatch();
      return;
    }
    const remainingMs = Math.max(0, expiresAt - Date.now());
    stopLatchTimerRef.current = window.setTimeout(() => {
      setStopLatchActive(false);
      stopLatchExpiresAtRef.current = null;
      stopLatchTimerRef.current = null;
    }, remainingMs);
  }, [clearStopLatch, stopLatchActive]);

  const lastLiveStreamMapRef = useRef<{
    sessionId: string | null;
    map: SessionStreamMap | null;
  }>({
    sessionId: null,
    map: null,
  });
  const liveStreamMap = useMemo(() => {
    const merged: SessionStreamMap = { ...(liveStreamMapRaw ?? {}) };
    if (streamOnlyLiveStreamMapRaw) {
      for (const [streamId, stream] of Object.entries(streamOnlyLiveStreamMapRaw)) {
        const existing = merged[streamId];
        const existingUpdatedAt = existing?.updatedAt ?? existing?.timestamp ?? 0;
        const candidateUpdatedAt = stream.updatedAt ?? stream.timestamp ?? 0;
        if (
          !existing ||
          (stream.status === 'running' && existing.status !== 'running') ||
          (stream.status === existing.status && candidateUpdatedAt > existingUpdatedAt)
        ) {
          merged[streamId] = stream;
        }
      }
    }
    if (Object.keys(merged).length > 0) {
      lastLiveStreamMapRef.current = {
        sessionId: effectiveLiveMapSessionId,
        map: merged,
      };
      return merged;
    }
    const previousMap = lastLiveStreamMapRef.current.map;
    if (previousMap && Object.values(previousMap).some(stream => stream.status === 'running')) {
      return previousMap;
    }
    if (lastLiveStreamMapRef.current.sessionId !== effectiveLiveMapSessionId) {
      return null;
    }
    return previousMap ?? null;
  }, [effectiveLiveMapSessionId, liveStreamMapRaw, streamOnlyLiveStreamMapRaw]);

  const updateStreamingOutput = useCallback(
    (updater: (prev: string) => string) => {
      setStreamingOutput(prev => {
        const normalizedPrev = isSyntheticFillerOutput(prev) ? '' : prev;
        const next = updater(normalizedPrev);
        if (next !== prev && syntheticFillerTextRef.current) {
          const marker = syntheticFillerTextRef.current;
          if (!areEquivalentTextChatFillerPhrases(next, marker)) {
            syntheticFillerTextRef.current = null;
          }
        }
        if (next === '') {
          streamingBufferRef.current = '';
          syntheticFillerTextRef.current = null;
          if (streamingThrottleRef.current) {
            clearTimeout(streamingThrottleRef.current);
            streamingThrottleRef.current = null;
          }
        }
        return next;
      });
    },
    [isSyntheticFillerOutput]
  );

  const liveStreamsRunning = useMemo(() => {
    if (!liveStreamMap) {
      return false;
    }
    return Object.values(liveStreamMap).some(entry => entry.status === 'running');
  }, [liveStreamMap]);
  const isRemoteScopedViewer = isRemoteScopedLocation();

  const conversationHydratedAt = useSessionConversationStore(state =>
    conversationSessionKey
      ? (state.hydratedAtBySessionId[
          effectiveRemoteDeviceId
            ? scopedConversationKey(conversationSessionKey, {
                deviceId: effectiveRemoteDeviceId,
                employeeId,
              })
            : conversationSessionKey
        ] ?? 0)
      : 0
  );

  const sessionHasPersistedPendingApproval = useMemo(() => {
    return hasPersistedPendingApproval({
      authoritativeConversation: conversationFromStore,
      authoritativeHydratedAt: conversationHydratedAt,
      fallbackConversations: [currentSession, conversationFromStore, initialSession],
    });
  }, [conversationFromStore, conversationHydratedAt, currentSession, initialSession]);

  useEffect(() => {
    if (!conversationFromStore || conversationHydratedAt <= 0) {
      return;
    }
    const authoritativeSessionId = conversationFromStore.id;
    if (!authoritativeSessionId || authoritativeSessionId !== conversationSessionKey) {
      return;
    }

    // Use the same scoped, live-first order as the list. Manual questions
    // keep their own input surface and never become approval buttons.
    const paused = conversationFromStore.pausedAction;
    const authoritativeApproval = paused?.type === 'manual' ? paused :
      pendingApprovalItems(conversationFromStore, {
        sessionId: authoritativeSessionId,
        employeeId: conversationFromStore.employeeId,
      }).find(({ approval }) =>
        isNativeApprovalPausedAction(approval) &&
        approval.sessionId === authoritativeSessionId &&
        approval.employeeId === conversationFromStore.employeeId &&
        !wasResolvedApproval(approval.id)
      )?.approval;
    if (
      isNativeApprovalPausedAction(authoritativeApproval) &&
      authoritativeApproval.status === 'pending' &&
      !wasResolvedApproval(authoritativeApproval.id)
    ) {
      setPendingToolApproval(previous =>
        previous?.id === authoritativeApproval.id &&
        previous.sessionId === authoritativeSessionId &&
        previous.employeeId === authoritativeApproval.employeeId &&
        previous.status === authoritativeApproval.status &&
        (!authoritativeApproval.executionDisconnected || previous.executionDisconnected)
          ? previous
          : authoritativeApproval
      );
      return;
    }

    // Clear only the exact hydrated session. A pending approval for another mounted chat is
    // independent state and must remain untouched.
    setPendingToolApproval(previous => {
      if (!previous) {
        return previous;
      }
      if (previous.sessionId && previous.sessionId !== authoritativeSessionId) {
        return previous;
      }
      return null;
    });
    if (
      (authoritativeApproval?.type === 'manual' && authoritativeApproval.status === 'pending') ||
      conversationFromStore.sessionContext?.awaitingUserMessage === true
    ) {
      return;
    }
    clearPausedAction(authoritativeSessionId);
    setCurrentSession(previous => {
      if (!previous || previous.id !== authoritativeSessionId) {
        return previous;
      }
      if (previous.pausedAction == null && previous.sessionContext?.hasPendingApproval !== true) {
        return previous;
      }
      return {
        ...previous,
        pausedAction: null,
        sessionContext: {
          ...(previous.sessionContext ?? {}),
          hasPendingApproval: false,
        },
      };
    });
  }, [
    clearPausedAction,
    conversationFromStore,
    conversationHydratedAt,
    conversationSessionKey,
    wasResolvedApproval,
    resolvedApprovalVersion,
    setCurrentSession,
    setPendingToolApproval,
  ]);

  const hasPendingApprovalSignal = useMemo(() => {
    if (sessionHasPersistedPendingApproval) {
      return true;
    }
    if (storeActiveSession?.hasPendingApproval) {
      return true;
    }
    if (pendingToolApproval?.status !== 'pending') {
      return false;
    }
    const pendingSessionId = pendingToolApproval.sessionId;
    return !pendingSessionId || !storeSessionKey || pendingSessionId === storeSessionKey;
  }, [
    pendingToolApproval?.sessionId,
    pendingToolApproval?.status,
    sessionHasPersistedPendingApproval,
    storeActiveSession?.hasPendingApproval,
    storeSessionKey,
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const currentTargetSessionId = () =>
      sessionIdRef.current ??
      sessionId ??
      currentSession?.id ??
      initialSession?.id ??
      storeSessionKey ??
      normalizedRouteSessionId ??
      null;
    const hydrateConnectedSession = (connectedSessionId: string) => {
      const targetSessionId = currentTargetSessionId();
      if (!targetSessionId || connectedSessionId !== targetSessionId ||
          (hydratedSessionsRef.current.has(targetSessionId) &&
            sessionEventsManager.isResumedConnection(targetSessionId))) {
        return;
      }
      // A renderer replacement loses its in-memory event cursor. Reconcile the durable session
      // snapshot whenever the replacement subscription binds; the conversation store merges by
      // stable backend/client IDs so replayed messages and tool executions remain exactly once.
      hydrateSessionRequestRef.current(targetSessionId);
    };
    const unsubscribe = sessionEventsManager.subscribeToConnectionState((connectedSessionId, state) => {
      if (state !== 'connected') {
        return;
      }
      hydrateConnectedSession(connectedSessionId);
    });
    // The stream may connect before this dialog's effect mounts. Subscribe first
    // so a subsequent transition and the current-state read cannot leave a gap.
    const targetSessionId = currentTargetSessionId();
    if (targetSessionId && sessionEventsManager.getConnectionState(targetSessionId) === 'connected') {
      hydrateConnectedSession(targetSessionId);
    }
    return unsubscribe;
  }, [
    currentSession?.id,
    initialSession?.id,
    isOpen,
    normalizedRouteSessionId,
    sessionId,
    storeSessionKey,
  ]);

  const isStoreStreaming = useMemo(() => {
    if (locallyAborted) {
      return false;
    }
    if (isStoppedSession) {
      return false;
    }
    const awaitingUserMessage =
      storeSessionKey && awaitingUserMessageRef.current[storeSessionKey] === true;
    const hiddenUntilUserMessage =
      storeSessionKey && hiddenUntilUserMessageRef.current[storeSessionKey] === true;
    if (awaitingUserMessage || hiddenUntilUserMessage) {
      return false;
    }
    if (!storeActiveSession) {
      return false;
    }

    const status = storeActiveSession.status;
    if (status === 'stopped' || status === 'ended') {
      return false;
    }

    const hasMeaningfulLocalOutput =
      typeof streamingOutput === 'string' &&
      streamingOutput.trim().length > 0 &&
      !isSyntheticFillerOutput(streamingOutput);
    const streamingLastActivity =
      storeActiveSession.streamingUpdatedAt ?? storeActiveSession.lastActivity ?? 0;
    const staleThresholdMs = isConnectionDegraded
      ? STREAM_STALE_WHILE_RECONNECTING_MS
      : hasMeaningfulLocalOutput
        ? STREAM_STALE_WITH_TEXT_MS
        : STREAM_STALE_BASE_MS;
    const isStreamingStale =
      streamingLastActivity > 0 && Date.now() - streamingLastActivity > staleThresholdMs;
    const hasReliableLiveStreamSignal =
      !isRemoteScopedViewer && liveStreamsRunning && !isConnectionDegraded;

    if (storeActiveSession.isStreaming) {
      if (
        isStreamingStale &&
        !hasMeaningfulLocalOutput &&
        !streamingBufferRef.current &&
        !hasReliableLiveStreamSignal
      ) {
        return false;
      }
      return true;
    }

    const hasStreamingOutput =
      typeof storeActiveSession.streamingOutput === 'string' &&
      storeActiveSession.streamingOutput.trim().length > 0 &&
      !isSyntheticFillerOutput(storeActiveSession.streamingOutput);

    return hasStreamingOutput || hasMeaningfulLocalOutput;
  }, [
    locallyAborted,
    isStoppedSession,
    wasManuallyStoppedSession,
    storeSessionEnded,
    storeSessionStopped,
    storeSessionKey,
    storeActiveSession?.status,
    storeActiveSession?.isStreaming,
    storeActiveSession?.streamingOutput,
    storeActiveSession?.streamingUpdatedAt,
    storeActiveSession?.lastActivity,
    isRemoteScopedViewer,
    liveStreamsRunning,
    isConnectionDegraded,
    streamingOutput,
    isSyntheticFillerOutput,
    streamHealthTick,
  ]);

  const hasHydratedSessionActivity = useMemo(() => {
    const candidates = [currentSession, conversationFromStore, initialSession];
    return candidates.some(candidate => {
      if (!candidate) {
        return false;
      }
      if ((candidate.messages?.length ?? 0) > 0) {
        return true;
      }
      if ((candidate.toolExecutions?.length ?? 0) > 0) {
        return true;
      }
      if (candidate.pausedAction) {
        return true;
      }
      if (candidate.liveStreamSnapshots && Object.keys(candidate.liveStreamSnapshots).length > 0) {
        return true;
      }
      const lastDialogContent = candidate.sessionContext?.lastDialogContent;
      return typeof lastDialogContent === 'string' && lastDialogContent.trim().length > 0;
    });
  }, [conversationFromStore, currentSession, initialSession]);

  useEffect(() => {
    if (!storeActiveSession?.isStreaming || isStoppedSession) {
      return;
    }
    const interval = window.setInterval(() => {
      setStreamHealthTick(prev => prev + 1);
    }, 5000);
    return () => {
      window.clearInterval(interval);
    };
  }, [isStoppedSession, storeActiveSession?.isStreaming]);

  useEffect(() => {
    if (!storeSessionKey || !storeActiveSession?.isStreaming) {
      return;
    }
    const streamingLastActivity =
      storeActiveSession.streamingUpdatedAt ?? storeActiveSession.lastActivity ?? 0;
    if (streamingLastActivity <= 0) {
      return;
    }
    const hasMeaningfulLocalOutput =
      typeof streamingOutput === 'string' &&
      streamingOutput.trim().length > 0 &&
      !isSyntheticFillerOutput(streamingOutput);
    const staleThresholdMs = isConnectionDegraded
      ? STREAM_STALE_WHILE_RECONNECTING_MS
      : hasMeaningfulLocalOutput
        ? STREAM_STALE_WITH_TEXT_MS
        : STREAM_STALE_BASE_MS;
    const staleForMs = Date.now() - streamingLastActivity;
    const hasReliableLiveStreamSignal =
      !isRemoteScopedViewer && liveStreamsRunning && !isConnectionDegraded;
    if (
      staleForMs <= staleThresholdMs ||
      hasReliableLiveStreamSignal ||
      Boolean(streamingBufferRef.current)
    ) {
      return;
    }
    const lastRecoveryAttemptAt = sessionStreamRecoveryAttemptAtRef.current[storeSessionKey] ?? 0;
    const recoveryDue = Date.now() - lastRecoveryAttemptAt >= STREAM_RECOVERY_RETRY_MS;
    const targetEmployeeId =
      currentSession?.employeeId ??
      storeActiveSession?.employeeId ??
      employeeId ??
      sessionContextRef.current[storeSessionKey]?.employeeId ??
      null;
    if (isRemoteScopedViewer) {
      // Hydration can restore the same stale snapshot. Reconcile it once and let
      // new stream activity or the normal history refresh drive further updates.
      if (lastRecoveryAttemptAt >= streamingLastActivity) return;
      sessionStreamRecoveryAttemptAtRef.current[storeSessionKey] = Date.now();
      console.warn('[ChatDialogController] Reconciling stale remote session stream', {
        sessionId: storeSessionKey,
        staleForMs,
        staleThresholdMs,
        streamingUpdatedAt: storeActiveSession.streamingUpdatedAt,
        lastActivity: storeActiveSession.lastActivity,
      });
      hydrateSessionRequestRef.current(storeSessionKey);
      markSessionActive(storeSessionKey, {
        isStreaming: false,
        lastActivity: Date.now(),
      });
      if (isSyntheticFillerOutput(streamingOutput)) {
        syntheticFillerTextRef.current = null;
        setStreamingOutput('');
      }
      return;
    }
    if (targetEmployeeId && recoveryDue) {
      sessionStreamRecoveryAttemptAtRef.current[storeSessionKey] = Date.now();
      console.warn('[ChatDialogController] Recovering stale session stream', {
        sessionId: storeSessionKey,
        staleForMs,
        staleThresholdMs,
        streamingUpdatedAt: storeActiveSession.streamingUpdatedAt,
        lastActivity: storeActiveSession.lastActivity,
      });
      hydrateSessionRequestRef.current(storeSessionKey);
      void sessionEventsManager
        .forceReconnect(storeSessionKey, targetEmployeeId)
        .catch((error: unknown) => {
          console.warn('[ChatDialogController] Failed to reconnect stale session stream', {
            sessionId: storeSessionKey,
            targetEmployeeId,
            error,
          });
        });
      return;
    }
    console.warn('[ChatDialogController] Clearing stale streaming session state', {
      sessionId: storeSessionKey,
      staleForMs,
      staleThresholdMs,
      streamingUpdatedAt: storeActiveSession.streamingUpdatedAt,
      lastActivity: storeActiveSession.lastActivity,
    });
    hydrateSessionRequestRef.current(storeSessionKey);
    markSessionActive(storeSessionKey, {
      isStreaming: false,
      lastActivity: Date.now(),
    });
    if (isSyntheticFillerOutput(streamingOutput)) {
      syntheticFillerTextRef.current = null;
      setStreamingOutput('');
    }
  }, [
    employeeId,
    currentSession?.employeeId,
    isConnectionDegraded,
    isRemoteScopedViewer,
    isSyntheticFillerOutput,
    liveStreamsRunning,
    markSessionActive,
    storeActiveSession?.employeeId,
    hasPendingApprovalSignal,
    storeActiveSession?.isStreaming,
    storeActiveSession?.lastActivity,
    storeActiveSession?.streamingUpdatedAt,
    storeSessionKey,
    streamHealthTick,
    streamingOutput,
  ]);

  useEffect(() => {
    if (!storeSessionKey) {
      return;
    }
    const lastActivity =
      storeActiveSession?.streamingUpdatedAt ?? storeActiveSession?.lastActivity ?? 0;
    const lastRecoveryAttemptAt = sessionStreamRecoveryAttemptAtRef.current[storeSessionKey] ?? 0;
    if (lastActivity > lastRecoveryAttemptAt) {
      delete sessionStreamRecoveryAttemptAtRef.current[storeSessionKey];
    }
  }, [storeActiveSession?.lastActivity, storeActiveSession?.streamingUpdatedAt, storeSessionKey]);

  useEffect(() => {
    if (
      !stopLatchActive ||
      !isConnectionDegraded ||
      !storeSessionKey ||
      pendingToolApproval?.status === 'pending'
    ) {
      return;
    }
    if (streamingBufferRef.current) {
      return;
    }
    const hasMeaningfulLocalOutput =
      typeof streamingOutput === 'string' &&
      streamingOutput.trim().length > 0 &&
      !isSyntheticFillerOutput(streamingOutput);
    if (hasMeaningfulLocalOutput) {
      return;
    }

    const timer = window.setTimeout(() => {
      if (!isConnectionDegraded) {
        return;
      }
      clearStopLatch();
      setLoading(false);
      if (storeActiveSession?.isStreaming) {
        markSessionActive(storeSessionKey, {
          isStreaming: false,
          lastActivity: Date.now(),
        });
      }
    }, 2500);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    clearStopLatch,
    isConnectionDegraded,
    isSyntheticFillerOutput,
    markSessionActive,
    pendingToolApproval?.status,
    stopLatchActive,
    storeActiveSession?.isStreaming,
    storeSessionKey,
    streamingOutput,
  ]);

  useEffect(() => {
    if (!loading) {
      return;
    }
    if (
      storeSessionStopped ||
      storeSessionEnded ||
      hasPendingApprovalSignal ||
      awaitingUserMessage ||
      hasHydratedSessionActivity
    ) {
      setLoading(false);
      return;
    }
    if (isStoreStreaming) {
      setLoading(false);
    }
  }, [
    awaitingUserMessage,
    hasHydratedSessionActivity,
    hasPendingApprovalSignal,
    isStoreStreaming,
    loading,
    storeSessionEnded,
    storeSessionStopped,
  ]);

  const hasExecutingToolExecution = useMemo(() => {
    const executions = currentSession?.toolExecutions ?? [];
    const normalized = normalizeConversationToolExecutions({
      toolExecutions: executions,
      messages: currentSession?.messages ?? [],
      awaitingUserMessage: currentSession?.sessionContext?.awaitingUserMessage === true,
    });
    return hasActiveToolExecution({
      awaitingUserMessage,
      sessionEnded: storeSessionEnded,
      sessionStopped: storeSessionStopped,
      executions: normalized,
    });
  }, [
    awaitingUserMessage,
    currentSession?.messages,
    currentSession?.sessionContext?.awaitingUserMessage,
    currentSession?.toolExecutions,
    storeSessionEnded,
    storeSessionStopped,
  ]);

  const effectiveLoading =
    !awaitingUserMessage &&
    !hasPendingApprovalSignal &&
    !isStoppedSession &&
    (loading || isStoreStreaming || stopLatchActive || hasExecutingToolExecution);

  const streamPreferences = useMemo<StreamPreferences>(() => {
    const defaults: StreamPreferences = {
      browser: true,
      app: true,
      desktop: true,
      terminal: true,
    };
    if (!streamPreferencesOverride) {
      return defaults;
    }
    return {
      browser:
        typeof streamPreferencesOverride.browser === 'boolean'
          ? streamPreferencesOverride.browser
          : defaults.browser,
      app:
        typeof streamPreferencesOverride.app === 'boolean'
          ? streamPreferencesOverride.app
          : typeof streamPreferencesOverride.desktop === 'boolean'
            ? streamPreferencesOverride.desktop
            : defaults.app,
      desktop:
        typeof streamPreferencesOverride.desktop === 'boolean'
          ? streamPreferencesOverride.desktop
          : defaults.desktop,
      terminal:
        typeof streamPreferencesOverride.terminal === 'boolean'
          ? streamPreferencesOverride.terminal
          : defaults.terminal,
    };
  }, [streamPreferencesOverride]);

  const agentFromStore = useAgentStore(
    useCallback(
      state => {
        if (!employeeId) return null;
        return (
          state.agents.find(entry => entry.id === employeeId) ??
          state.agents.find(entry => {
            const candidateSlug = (entry as { slug?: string }).slug;
            return typeof candidateSlug === 'string' && candidateSlug === employeeId;
          }) ??
          null
        );
      },
      [employeeId]
    )
  );
  const sessionEmployeeId = currentSession?.employeeId ?? initialSession?.employeeId ?? null;
  const sessionAgentFromStore = useAgentStore(
    useCallback(
      state => {
        if (!sessionEmployeeId) {
          return null;
        }
        return (
          state.agents.find(entry => entry.id === sessionEmployeeId) ??
          null
        );
      },
      [sessionEmployeeId]
    )
  );

  const hydrationRetryAttemptsRef = useRef<Record<string, number>>({});
  const hydrationInflightRef = useRef<Record<string, boolean>>({});
  const hydrationCompletedAtRef = useRef<Record<string, number>>({});
  const recentToolHydrationInflightRef = useRef<Record<string, boolean>>({});
  const recentToolHydratedSessionsRef = useRef<Set<string>>(new Set());
  const recentToolHydrationCompletedAtRef = useRef<Record<string, number>>({});
  const pendingApprovalHydrationAttemptAtRef = useRef<Record<string, number>>({});
  const sharedConversationAdoptionSignatureRef = useRef<Record<string, string>>({});
  const hydrationRequestSignatureRef = useRef<Record<string, string>>({});
  const streamHydrationOpenRef = useRef(false);

  const resolvedApiAgent = useMemo<Agent | ApiAgent | null>(() => {
    const storeAgent = agentFromStore ?? sessionAgentFromStore;
    if (!agentConfigOverride) {
      return storeAgent;
    }
    if (!storeAgent) {
      return agentConfigOverride;
    }
    // Mini-chat phrase seeding can pass a partial override. Merge it onto the
    // real agent so chat UI does not render with a stub that is missing fields.
    return {
      ...storeAgent,
      ...agentConfigOverride,
      name: agentConfigOverride.name || storeAgent.name,
      examplePhrases:
        Array.isArray(agentConfigOverride.examplePhrases) &&
        agentConfigOverride.examplePhrases.length > 0
          ? agentConfigOverride.examplePhrases
          : storeAgent.examplePhrases,
    };
  }, [agentConfigOverride, agentFromStore, sessionAgentFromStore]);

  const resolvedAgent = useMemo<ChatAgentSummary | null>(
    () => toAgentSummary(resolvedApiAgent),
    [resolvedApiAgent]
  );
  const agent = resolvedAgent;
  const agentConfig = resolvedApiAgent;
  const resolvedAgentName = useMemo(() => {
    const sessionName =
      (currentSession?.employeeId === employeeId ? currentSession.agentName?.trim() : '') ||
      (initialSession?.employeeId === employeeId ? initialSession.agentName?.trim() : '');
    if (sessionName) {
      return sessionName;
    }
    const name = agent?.name?.trim();
    if (name && name.length > 0) {
      return name;
    }
    return 'Assistant';
  }, [agent?.name, employeeId, currentSession?.employeeId, currentSession?.agentName,
    initialSession?.employeeId, initialSession?.agentName]);
  const queueing = queueSubmitting;
  useProviderQuotaDialogSync({
    currentSession,
    resolvedAgent,
    lastQuotaDialogSignatureRef,
    setProviderQuotaDialog,
    setProviderQuotaDialogOpen,
    ensureDate,
    isAuthErrorMessage,
  });



  const { applySnapshotsToLiveStreamStore, hydrateSessionLiveStreams, forceHydrateLiveStreams } =
    useLiveStreams({
      employeeId,
      deviceId: effectiveRemoteDeviceId,
      currentSessionId: currentSession?.id ?? null,
      currentSessionEmployeeId: currentSession?.employeeId ?? null,
      resolvedEmployeeId: resolvedAgent?.id ?? null,
      sessionId,
      sessionIdRef,
      liveStreamHydrationStateRef,
      markSessionEnded,
      liveStreamHydrationTail: LIVE_STREAM_HYDRATION_TAIL,
    });

  useEffect(() => {
    const nextSessionId = resolveSessionIdForRef({
      sessionId,
      initialSessionId: initialSession?.id ?? null,
      currentSessionId: currentSession?.id ?? null,
      previousSessionId: sessionIdRef.current,
      normalize: normalizeSessionId,
    });
    if (nextSessionId !== sessionIdRef.current) {
      sessionIdRef.current = nextSessionId;
    }
    appliedSnapshotVersionRef.current = null;
  }, [normalizeSessionId, sessionId, initialSession?.id, currentSession?.id]);

  const {
    rebuildConversationFromEvents,
    appendPendingMessages,
    appendMessageToSessionEvents,
    removeMessageFromSessionEvents,
  } = useChatSessionEventCache({
    sessionContextRef,
    sessionEventsRef,
    sessionIdRef,
    pendingClientMessagesRef,
    setCurrentSession,
    onConversationRebuilt: (targetSessionId, context, conversation) => {
      sessionContextRef.current[targetSessionId] = {
        ...context,
        sessionContext: conversation.sessionContext,
        title: conversation.title,
      };
    },
  });

  const recordServerTiming = useCallback((event: StreamEvent, sessionId: string) => {
    if (!sessionId || !event || typeof event !== 'object') {
      return;
    }
    const timing = event.__serverTiming;
    if (!timing || typeof timing !== 'object') {
      return;
    }
    const clientReceivedAt = Date.now();
    const computeLatency = (value: unknown): number | null => {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return null;
      }
      return Math.max(0, clientReceivedAt - value);
    };
    const serverLatency = computeLatency(timing.emittedAt);
    const sourceLatency = computeLatency(timing.sourceTimestamp);

    const stats = sessionLatencyStatsRef.current[sessionId] ?? {
      maxServerToClient: 0,
      maxSourceToClient: 0,
    };

    if (serverLatency !== null) {
      stats.maxServerToClient = Math.max(stats.maxServerToClient, serverLatency);
    }
    if (sourceLatency !== null) {
      stats.maxSourceToClient = Math.max(stats.maxSourceToClient, sourceLatency);
    }

    sessionLatencyStatsRef.current[sessionId] = stats;
  }, []);

  const { deriveHistoryPaginationState, loadOlderHistory } = useSessionHistory({
    employeeId,
    deviceId: effectiveRemoteDeviceId,
    sessionId,
    resolvedEmployeeId: resolvedAgent?.id,
    currentSession,
    sessionIdRef,
    sessionEventsRef,
    sessionContextRef,
    historyPaginationBySession,
    setHistoryPaginationBySession,
    setCurrentSession,
    olderSessionHistoryPageSize: OLDER_SESSION_HISTORY_PAGE_SIZE,
  });
  const {
    initializeSessionFromConversation,
    hydrateSession,
    syncSessionId,
    ensureSessionForVoice,
  } = useSessionLifecycle({
    employeeId,
    deviceId: effectiveRemoteDeviceId,
    sessionId,
    currentSession,
    resolvedAgent,
    sessionApiConfig,
    normalizeSessionId,
    normalizedSessionContext,
    setSessionId,
    setCurrentSession,
    setStreamingOutput,
    syntheticFillerTextRef,
    streamingBufferRef,
    sessionIdRef,
    sessionEventsRef,
    sessionContextRef,
    pendingClientMessagesRef,
    awaitingUserMessageRef,
    hiddenUntilUserMessageRef,
    processedEventCursorsRef,
    liveProcessedEventBufferRef,
    lastLiveEventSignatureRef,
    hydratedSessionsRef,
    hydrationCompletedAtRef,
    hydrationInflightRef,
    hydrationRetryAttemptsRef,
    recentToolHydratedSessionsRef,
    recentToolHydrationCompletedAtRef,
    recentToolHydrationInflightRef,
    hydrateSessionLiveStreams,
    applySnapshotsToLiveStreamStore,
    appendPendingMessages,
    deriveHistoryPaginationState,
    setHistoryPaginationBySession,
    setHydratingSession,
    initialSession,
    setLoading,
    markSessionActive,
    updateAwaitingUserMessageState,
    windowed,
  });
  hydrateSessionRequestRef.current = (targetSessionId: string) => {
    void hydrateSession(targetSessionId, { force: true });
  };

  useEffect(() => {
    if (!normalizedRouteSessionId) {
      return;
    }

    const activeRefId = normalizeSessionId(sessionIdRef.current);
    const activeStateId = normalizeSessionId(sessionId);
    const activeConversationId = normalizeSessionId(currentSession?.id);
    const hasMismatchedConversation =
      Boolean(activeConversationId) && activeConversationId !== normalizedRouteSessionId;

    const shouldSyncRouteSession =
      activeRefId !== normalizedRouteSessionId ||
      activeStateId !== normalizedRouteSessionId ||
      hasMismatchedConversation;

    if (shouldSyncRouteSession) {
      syncSessionId(normalizedRouteSessionId);
      if (sessionIdRef.current !== normalizedRouteSessionId) {
        sessionIdRef.current = normalizedRouteSessionId;
      }
      if (activeStateId !== normalizedRouteSessionId) {
        setSessionId(normalizedRouteSessionId);
      }
      if (hasMismatchedConversation) {
        setCurrentSession(null);
        setStreamingOutput('');
        syntheticFillerTextRef.current = null;
        streamingBufferRef.current = '';
      }
    }

    if (shouldSyncRouteSession || routeSessionHydrationRef.current !== normalizedRouteSessionId) {
      routeSessionHydrationRef.current = normalizedRouteSessionId;
      void hydrateSession(normalizedRouteSessionId, { force: true });
    }
  }, [
    currentSession?.id,
    hydrateSession,
    normalizeSessionId,
    normalizedRouteSessionId,
    sessionId,
    setSessionId,
    syncSessionId,
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const isClientVisible = (): boolean => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return false;
      }
      if (typeof window !== 'undefined') {
        const mobileState = (window as any).__AGLIT_MOBILE_APP_STATE__;
        if (typeof mobileState === 'string' && mobileState !== 'active') {
          return false;
        }
      }
      return true;
    };

    const recoverVisibleSession = (reason: string) => {
      if (!isClientVisible()) {
        return;
      }
      // Mini chats all mount ChatDialog with isOpen. Window focus must not force-hydrate
      // every docked session; that re-enters updateConversation on huge transcripts.
      if (windowed) {
        return;
      }
      const targetSessionId =
        sessionIdRef.current ??
        sessionId ??
        currentSession?.id ??
        initialSession?.id ??
        storeSessionKey ??
        normalizedRouteSessionId ??
        null;
      if (!targetSessionId) {
        return;
      }
      const now = Date.now();
      const lastAttemptAt = visibleSessionRecoveryAttemptRef.current[targetSessionId] ?? 0;
      if (now - lastAttemptAt < 5000) {
        return;
      }
      visibleSessionRecoveryAttemptRef.current[targetSessionId] = now;

      const targetEmployeeId =
        currentSession?.employeeId ??
        initialSession?.employeeId ??
        storeActiveSession?.employeeId ??
        sessionContextRef.current[targetSessionId]?.employeeId ??
        employeeId ??
        resolvedAgent?.id ??
        null;

      console.warn('[ChatDialogController] Recovering visible session after foreground event', {
        sessionId: targetSessionId,
        employeeId: targetEmployeeId,
        reason,
      });
      if (!targetEmployeeId || !hydratedSessionsRef.current.has(targetSessionId)) {
        void hydrateSession(targetSessionId, { force: true });
      }
      if (targetEmployeeId) {
        void sessionEventsManager.forceReconnect(targetSessionId, targetEmployeeId).catch(error => {
          console.warn('[ChatDialogController] Failed visible session SSE recovery', {
            sessionId: targetSessionId,
            employeeId: targetEmployeeId,
            reason,
            error,
          });
        });
        void hydrateSessionLiveStreams(targetEmployeeId, targetSessionId, { force: true });
      }
    };

    const handleFocus = () => recoverVisibleSession('focus');
    const handlePageShow = () => recoverVisibleSession('pageshow');
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        recoverVisibleSession('visibilitychange');
      }
    };
    const handleMobileAppState = () => recoverVisibleSession('mobile-app-active');

    window.addEventListener('focus', handleFocus);
    window.addEventListener('pageshow', handlePageShow);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('aglitMobileAppStateChange', handleMobileAppState as EventListener);

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('pageshow', handlePageShow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener(
        'aglitMobileAppStateChange',
        handleMobileAppState as EventListener
      );
    };
  }, [
    employeeId,
    currentSession?.employeeId,
    currentSession?.id,
    hydrateSession,
    hydrateSessionLiveStreams,
    initialSession?.employeeId,
    initialSession?.id,
    isOpen,
    windowed,
    normalizedRouteSessionId,
    resolvedAgent?.id,
    sessionId,
    storeActiveSession?.employeeId,
    storeSessionKey,
  ]);



  useEffect(() => {
    const targetSessionId = currentSession?.id ?? sessionId ?? initialSession?.id ?? null;
    const targetEmployeeId = employeeId ?? currentSession?.employeeId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId || !targetEmployeeId) {
      return;
    }

    const maybeHydrate = () => {
      const streams = useLiveStreamStore.getState().getSessionStreams(targetSessionId);
      if (streams.length === 0) {
        return;
      }
      const maxFrames = streams.reduce((max, stream) => {
        const count = stream.frames?.length ?? 0;
        return count > max ? count : max;
      }, 0);
      const hasRunning = streams.some(stream => stream.status === 'running');
      if (maxFrames <= 1 || !hasRunning) {
        void hydrateSessionLiveStreams(targetEmployeeId, targetSessionId, { force: true });
      }
    };

    // One snapshot read when the chat opens or its stream (re)connects; the streams
    // carry every later live-stream change.
    maybeHydrate();
  }, [
    activeSessionsConnectionState,
    employeeId,
    currentSession?.employeeId,
    currentSession?.id,
    hydrateSessionLiveStreams,
    initialSession?.id,
    resolvedAgent?.id,
    sessionId,
  ]);

  useEffect(() => {
    if (!isOpen || !forkSessionId) {
      return;
    }
    const normalizedForkSessionId = normalizeSessionId(forkSessionId);
    if (!normalizedForkSessionId) {
      return;
    }
    forkHydratedRef.current = false;
    setForkedFromSessionId(normalizedForkSessionId);
    setSessionId(prev => {
      if (prev && prev !== normalizedForkSessionId) {
        return prev;
      }
      return normalizedForkSessionId;
    });
    void hydrateSession(normalizedForkSessionId, { force: true });
  }, [forkSessionId, hydrateSession, isOpen, normalizeSessionId]);

  useEffect(() => {
    const normalizedForkSessionId = normalizeSessionId(forkSessionId);
    if (!normalizedForkSessionId || !employeeId) {
      return;
    }
    void hydrateSessionLiveStreams(employeeId, normalizedForkSessionId, { force: false });
  }, [forkSessionId, employeeId, hydrateSessionLiveStreams, normalizeSessionId]);

  useEffect(() => {
    const normalizedSessionId = normalizeSessionId(sessionId);
    const normalizedForkSessionId = normalizeSessionId(forkSessionId);
    if (!normalizedSessionId || !employeeId || normalizedForkSessionId === normalizedSessionId) {
      return;
    }
    void hydrateSessionLiveStreams(employeeId, normalizedSessionId, { force: false });
  }, [sessionId, employeeId, forkSessionId, hydrateSessionLiveStreams, normalizeSessionId]);

  useEffect(() => {
    if (!forkedFromSessionId || !currentSession) {
      return;
    }
    if (currentSession.id !== forkedFromSessionId) {
      return;
    }
    if (forkHydratedRef.current) {
      return;
    }
    forkHydratedRef.current = true;
  }, [currentSession, forkedFromSessionId]);

  const agentChatModel = useMemo<string | null>(() => {
    if (!resolvedApiAgent) {
      return null;
    }
    const agentChatProvider = resolvedApiAgent.providerSettings?.chatProvider;
    if (!agentChatProvider || (agentChatProvider as string) === 'system') {
      return null;
    }
    const value = resolvedApiAgent.providerSettings?.chatModel;
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, [resolvedApiAgent]);

  const effectiveModel = useMemo<string | null>(() => {
    return agentChatModel ?? null;
  }, [agentChatModel]);

  const resetAndClose = useCallback(() => {
    setErrorBanner(null);
    setProviderQuotaDialog(null);
    onClose();
  }, [onClose]);

  const [chatStreamEvents] = useState(createChatStreamEventQueue);
  const processStreamEvent = useCallback(
    (event: StreamEvent, context: { sessionId: string; markAsActive?: boolean }) => {
      const trackedSessionId = context.sessionId;
      if (!trackedSessionId) {
        return;
      }
      chatStreamEvents.publish(trackedSessionId, event);
    },
    [chatStreamEvents]
  );
  const processStreamEventRef = useRef(processStreamEvent);
  useEffect(() => {
    processStreamEventRef.current = processStreamEvent;
  }, [processStreamEvent]);

  const activeHistorySessionId = sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
  const activeHistoryState = activeHistorySessionId
    ? historyPaginationBySession[activeHistorySessionId]
    : undefined;


  const { examplePhrases } = useChatDialogExamplePhrases({
    resolvedAgent: agent,
  });
  useChatDialogOpenHydration({
    isOpen,
    forkHydratedRef,
    setForkedFromSessionId,
    forkSessionId: props.forkSessionId ?? null,
    previousIsOpenRef,
    sessionIdRef,
    sessionId,
    initialSession,
    storeSessionKey,
    recentToolHydratedSessionsRef,
    sessionApiConfig: props.sessionApiConfig,
    isConversationHistoryFullyHydrated,
    logRecentChatDebug,
    hydratedSessionsRef,
    hydrateSession,
    sharedConversationAdoptionSignatureRef,
    hydrationRequestSignatureRef,
    streamHydrationOpenRef,
    resolvedAgent: agent,
    employeeId,
    deviceId,
    hydrateSessionLiveStreams,
    normalizeSessionId,
    initializeSessionFromConversation,
    setHistoryPaginationBySession,
    deriveHistoryPaginationState,
    defaultHistoryPaginationState,
    setSessionId,
    currentSession,
    getConversationHistoryHydrationSignature,
  });
  useSessionEventProcessor({
    sessionId,
    deviceId: effectiveRemoteDeviceId,
    currentSession,
    authoritativeConversation: conversationFromStore,
    authoritativeHydratedAt: conversationHydratedAt,
    storeSessionKey,
    employeeId,
    resolvedAgent: agent,
    storeSessionEnded,
    storeSessionStopped,
    pendingToolApproval,
    sessionIdRef,
    initialSession,
    processedEventCursorsRef,
    liveProcessedEventBufferRef,
    lastLiveEventSignatureRef,
    serializeEvent,
    processStreamEventRef,
    storeActiveSession,
    wasResolvedApproval,
    resolvedApprovalVersion,
    setPendingToolApproval,
    isOpen,
    hydrateSession,
    pendingApprovalHydrationAttemptAtRef,
    clearPausedAction,
    sessionContextRef,
    sessionEventsRef,
    setCurrentSession,
    // Windowed dialogs are the small dock cards, several of which stream at once.
    // Batch their live event processing; full-size chats keep per-notification updates.
    liveEventBatchMs: windowed ? 250 : 0,
  });
  const { liveStreams, orderedStreams, visualStreams, desktopStream } =
    useChatDialogLiveStreamsView({
      liveStreamMap,
      sessionId,
      handoffStreamSessionId: publicStreamOnlySessionId,
      currentSession,
      employeeId,
      deviceId: effectiveRemoteDeviceId,
      isPublicLayout,
      storeActiveSession,
      storeSessionEnded,
      storeSessionStopped,
      applySnapshotsToLiveStreamStore,
      sessionContextRef,
    });
  const { refreshQueuedMessages, confirmTodoCancellation } = useChatTodo({
    deviceId: effectiveRemoteDeviceId,
    employeeId,
    sessionId,
    sessionIdRef,
    currentSession,
    setQueuedMessages,
    setQueuedPendingCount,
    queuedTodoRefreshCache,
    queuedTodoRefreshInflight,
  });
  const { handleSessionPreludeEvent } = useSessionPreludeEvents({
    deviceId: effectiveRemoteDeviceId,
    employeeId,
    sessionId,
    currentSession,
    followUpReceivedAtRef,
    awaitingUserMessageRef,
    sessionIdRef,
    queuedMessageStartRef,
    sessionEndedRef,
    updateAwaitingUserMessageState,
    markSessionActive,
    setCurrentSession,
    setQueuedMessages,
    setQueuedPendingCount,
    queuedTodoRefreshCache,
    queuedTodoRefreshInflight,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setLoading,
  });
  const { handleProviderErrorEvent } = useProviderErrorEvents({
    currentSession,
    resolvedAgent: agent,
    setCurrentSession,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setStreamingOutput,
    setLoading,
    markSessionActive,
    sessionEndedRef,
    lastProviderErrorSignatureRef,
    streamingBufferRef,
    syntheticFillerTextRef,
    info: showInfo,
  });
  const { handleSessionTerminalEvent } = useSessionTerminationEvents({
    employeeId,
    currentSession,
    resolvedAgent: agent,
    setCurrentSession,
    useSessionConversationStoreState: useSessionConversationStore.getState(),
    awaitingUserMessageRef,
    updateLocalSessionContext,
    updateAwaitingUserMessageState,
    markSessionActive,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setStreamingOutput,
    streamingOutputRef,
    syntheticFillerTextRef,
    setLoading,
    hiddenUntilUserMessageRef,
    pendingToolApproval,
    storeActiveSession,
    refreshQueuedMessages,
    handleStreamRef,
    sessionEndedRef,
    retryBackoffSessionsRef,
    endedSessionIdRef,
    setPendingToolApproval,
    setApprovingToolId,
    setRejectingToolId,
    markSessionEnded,
    hydrateSession,
    hydrateSessionLiveStreams,
    windowed,
    isSyntheticFillerOutput,
  });
  const { handleLiveStreamEnvelopeEvent } = useLiveStreamEnvelopeEvents({
    employeeId,
    resolvedAgent: agent,
    serializeEvent,
    lastLiveEventSignatureRef,
  });
  const { handleToolStateEvent } = useToolStateEvents({
    currentSession,
    storeActiveSession,
    pendingToolApproval,
    awaitingUserMessageRef,
    sessionEndedRef,
    resolvedAgent: agent,
    employeeId,
    updateLastDialogContent,
    updateLocalSessionContext,
    updateAwaitingUserMessageState,
    setLoading,
    setCurrentSession,
    setPendingToolApproval,
    setApprovingToolId,
    setRejectingToolId,
    markSessionActive,
    showToolApprovalNotification,
    wasResolvedApproval,
    rememberResolvedApproval,
    clearPausedAction,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setStreamingOutput,
    streamingOutputRef,
    syntheticFillerTextRef,
    activateStopLatch,
    refreshQueuedMessages,
  });
  const { handleToolTimelineEvent } = useToolTimelineEvents({
    hideToolEvents: props.hideToolEvents ?? false,
    updateToolExecutionRecord,
  });
  const { handleMessageStreamEvent } = useMessageStreamEvents({
    hiddenUntilUserMessageRef,
    sessionEventsRef,
    clearSlowTextFillers,
    streamingBufferRef,
    isSyntheticFillerOutput,
    syntheticFillerTextRef,
    setStreamingOutput,
    streamingThrottleRef,
    updateToolExecutionRecord,
    updateStreamingOutput,
    rebuildConversationFromEvents,
  });
  const { audioPlayback, handleAudioPlaybackEvent, dismissAudioPlayback } = useSessionAudioPlayback({
    sessionId: sessionId ?? currentSession?.id ?? initialSession?.id ?? null,
    enabled: isOpen,
  });
  const { handleRemoteUiBridgeEvent } = useRemoteUiBridgeEvents({});
  const remoteLiveActivityHydrationRequestedAtRef = useRef<Record<string, number>>({});
  const requestRemoteLiveActivityHydration = useCallback(
    (trackedSessionId: string, normalizedEventType: string) => {
      if (!isPublicLayout) {
        return;
      }
      const shouldHydrate =
        normalizedEventType === 'output' ||
        normalizedEventType === 'error_output' ||
        normalizedEventType === 'message_added' ||
        normalizedEventType === 'tool_start' ||
        normalizedEventType === 'tool_complete' ||
        normalizedEventType === 'tool_error' ||
        normalizedEventType === 'live_stream_event' ||
        normalizedEventType === 'live_stream_snapshot' ||
        normalizedEventType === 'session_finalized' ||
        normalizedEventType === 'session_stop' ||
        normalizedEventType === 'stopped';
      if (!shouldHydrate) {
        return;
      }
      const now = Date.now();
      const lastRequestedAt =
        remoteLiveActivityHydrationRequestedAtRef.current[trackedSessionId] ?? 0;
      if (now - lastRequestedAt < 1500) {
        return;
      }
      remoteLiveActivityHydrationRequestedAtRef.current[trackedSessionId] = now;
      void hydrateSession(trackedSessionId, { force: true });
    },
    [hydrateSession, isPublicLayout]
  );
  const handlePublishedStreamEvent = useCallback(
    (envelope: ChatStreamEventEnvelope) => {
      const { event, normalizedEventType, sessionId: trackedSessionId } = envelope;

      recordServerTiming(event, trackedSessionId);
      if (normalizedEventType === 'session_stop' && event.reason === 'task_reassigned') {
        void hydrateSession(trackedSessionId, { force: true, terminal: true });
      } else {
        requestRemoteLiveActivityHydration(trackedSessionId, normalizedEventType);
      }

      if (handleSessionPreludeEvent(event, normalizedEventType, trackedSessionId)) {
        return;
      }

      if (handleProviderErrorEvent(event as ProviderErrorStreamEvent, trackedSessionId)) {
        return;
      }

      if (handleSessionTerminalEvent(event, trackedSessionId)) {
        return;
      }

      if (handleLiveStreamEnvelopeEvent(event, trackedSessionId)) {
        return;
      }

      handleToolStateEvent(event, normalizedEventType, trackedSessionId);

      if (handleToolTimelineEvent(event, normalizedEventType, trackedSessionId)) {
        return;
      }

      if (handleMessageStreamEvent(event, trackedSessionId)) {
        return;
      }

      handleAudioPlaybackEvent(event, trackedSessionId);
      handleRemoteUiBridgeEvent(event, trackedSessionId);
    },
    [

      handleLiveStreamEnvelopeEvent,
      handleMessageStreamEvent,
      handleProviderErrorEvent,
      handleRemoteUiBridgeEvent,
      handleAudioPlaybackEvent,
      handleSessionPreludeEvent,
      handleSessionTerminalEvent,
      handleToolStateEvent,
      handleToolTimelineEvent,
      hydrateSession,
      recordServerTiming,
      requestRemoteLiveActivityHydration,
    ]
  );
  useChatStreamEventSubscription(chatStreamEvents, handlePublishedStreamEvent);
  useEffect(() => {
    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    if (!activeSessionId) {
      setQueuedMessages([]);
      setQueuedPendingCount(0);
      return;
    }
    void refreshQueuedMessages(activeSessionId);
  }, [
    currentSession?.id,
    refreshQueuedMessages,
    sessionId,
    sessionIdRef,
    setQueuedMessages,
    setQueuedPendingCount,
  ]);
  const { handleStream, queueMessageToSession, appendQueuedMessageLocally } = useChatInput({
    conversationScope: effectiveRemoteDeviceId
      ? { deviceId: effectiveRemoteDeviceId, employeeId }
      : undefined,
    resolvedAgent: agent,
    deviceId: effectiveRemoteDeviceId,
    employeeId,
    currentSession,
    hydrateSession,
    processStreamEvent,
    sessionId,
    forkedFromSessionId,
    initialSession,
    normalizeSessionId,
    showError,
    info: showInfo,
    isConnectionDegraded,
    streamPreferences,
    sessionApiConfig: props.sessionApiConfig,
    clearLiveStream,
    clearStopLatch,
    initializeSessionFromConversation,
    effectiveModel,
    resolvedApiAgent: agentConfig,
    markSessionActive,
    updateAwaitingUserMessageState,
    providerQuotaDialog,
    providerQuotaDialogOpen,
    promoteSketchAttachmentStreams,
    setProviderQuotaDialog,
    setProviderQuotaDialogOpen,
    sessionIdRef,
    awaitingUserMessageRef,
    hiddenUntilUserMessageRef,
    shouldQueueTextInputForPendingApproval,
    pendingToolApproval,
    storeActiveSession,
    streamingOutput,
    streamingBufferRef,
    liveStreamsRunning,
    sessionEndedRef,
    isSendingRef,
    activateStopLatch,
    setLoading,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setErrorBanner,
    setMessage,
    setCurrentSession,
    setQueueSubmitting,
    setLocallyAborted,
    normalizedSessionContext,
    setSessionId,
    hydratedSessionsRef,
    setForkedFromSessionId,
    forkHydratedRef,
    clearLocalStoppedSession,
    activeStreamControllerRef,
    ensureClientMessageId,
    pendingClientMessagesRef,
    updateStreamingOutput,
    serializeEvent,
    liveProcessedEventBufferRef,
    sessionContextRef,
    activeStreamIdRef,
    retryBackoffSessionsRef,
    normalizeProviderInput,
    appendMessageToSessionEvents,
    removeMessageFromSessionEvents,
    updateLocalSessionContext,
    queueSubmittingRef,
    lastQueuedMessageRef,
    queuedMessageStartRef,
  });
  const { handleApproveTool, handleRejectTool, acknowledgeApprovalResolution } = useToolApprovals({
    approvalOwnerScope:
      effectiveRemoteDeviceId && currentSession?.employeeId
        ? {
            deviceId: effectiveRemoteDeviceId,
            employeeId: currentSession.employeeId,
          }
        : undefined,
    biometricToolApprovalEnabled,
    pendingToolApproval,
    setPendingToolApproval,
    setApprovingToolId,
    setRejectingToolId,
    currentSessionId: currentSession?.id ?? null,
    currentSessionEmployeeId: currentSession?.employeeId ?? null,
    storeSessionKey,
    sessionId,
    clearPausedAction,
    rememberResolvedApproval,
    showError,
    info: showInfo,
    approvalTimeoutRef,
    lastToolApprovalAuthAtRef,
    toolApprovalTouchIdTtlMs: AUTO_APPROVE_TOUCH_ID_TTL_MS,
    isStalePendingApprovalError,
    onApproveSuccess: approvalResult => {
      sessionEndedRef.current = false;
      const resolvedSessionId =
        pendingToolApproval?.sessionId ?? currentSession?.id ?? storeSessionKey ?? sessionId;
      if (!resolvedSessionId) {
        return;
      }
      releaseApprovalRunStateIfInactive(approvalResult.result?.providerActive, () => {
        clearStopLatch();
        isSendingRef.current = false;
        setLoading(false);
        markSessionActive(resolvedSessionId, {
          lastActivity: Date.now(),
          isStreaming: false,
          hasPendingApproval: false,
        });
      });
    },
    updateToolExecutionRecord,
  });
  useEffect(() => {
    handleApproveToolRef.current = handleApproveTool;
  }, [handleApproveTool, handleApproveToolRef]);
  useEffect(() => {
    handleStreamRef.current = handleStream;
  }, [handleStream, handleStreamRef]);
  const [localSendPending, setLocalSendPending] = useState(false);
  const [modelSavePending, setModelSavePending] = useState(false);
  const modelSavePendingRef = useRef(false);
  const [userMessageSentCounter, setUserMessageSentCounter] = useState(0);
  const onQueuedUserMessage = useCallback(() => setUserMessageSentCounter(prev => prev + 1), []);
  const {
    handleSendMessage,
    sendTextMessage,
    sendVoiceMessage,
    handleQueueMessage,
    handleQueuePendingMessage,
  } = useChatInputActions({
    employeeId,
    resolvedAgentName,
    message,
    setMessage,
    sessionId,
    sessionIdRef,
    currentSessionId: currentSession?.id ?? null,
    showError,
    handleStream,
    queueMessageToSession,
    onQueuedUserMessage,
  });
  const { handleExamplePhraseClick, abortStreaming, reconnectSession } = useChatSessionControls({
    employeeId,
    resolvedAgent: agent,
    currentSession,
    sessionId,
    storeSessionKey,
    sessionIdRef,
    isOpen,
    errorBanner,
    setErrorBanner,
    hydrateSession,
    setMessage,
    handleStream,
    storeMarkSessionStoppedLocally,
    clearPausedAction,
    setPendingToolApproval,
    setApprovingToolId,
    setRejectingToolId,
    setCurrentSession,
    setLocallyAborted,
    activeStreamControllerRef,
    setLoading,
    setSlowTextFillerPending,
    setSlowTextFillerText,
    setStreamingOutput,
    syntheticFillerTextRef,
    clearStopLatch,
  });
  const chatActiveSessionKey = sessionId ?? currentSession?.id ?? null;
  const chatActiveSessionEntry = useSessionStreamingStore(state =>
    chatActiveSessionKey ? state.activeSessions[chatActiveSessionKey] : undefined
  );
  const chatSessionActivityState = deriveSessionActivityState(chatActiveSessionEntry);
  // The local send flag bridges the moment between dispatching a turn and the first
  // active-session update. The send request can stay open long after the turn ends
  // (slowly on a lossy channel), and the flag used to keep Stop on screen that whole
  // time. Once the session record reports a turn that ended after this send began,
  // the record wins.
  const localSendStartedAtRef = useRef(0);
  useEffect(() => {
    localSendStartedAtRef.current = localSendPending ? Date.now() : 0;
  }, [localSendPending]);
  const localSendSuperseded = Boolean(
    localSendPending && localSendStartedAtRef.current > 0 &&
    (chatSessionActivityState.isStopped || chatSessionActivityState.isEnded) &&
    chatActiveSessionEntry?.turnEnded === true &&
    (chatActiveSessionEntry.streamingUpdatedAt ?? chatActiveSessionEntry.lastActivity ?? 0) >
      localSendStartedAtRef.current + 1_500
  );
  const localSendActive = localSendPending && !localSendSuperseded;
  const chatSessionRecordActive = chatSessionActivityState.isRunActive;
  const chatSessionStreamingActive = Boolean(
    chatSessionRecordActive && chatActiveSessionEntry?.isStreaming === true
  );
  const chatSessionPendingApprovalActive = Boolean(
    chatSessionRecordActive && chatActiveSessionEntry?.hasPendingApproval === true
  );
  const pendingToolApprovalActive = Boolean(
    !wasManuallyStoppedSession && pendingToolApproval?.status === 'pending'
  );
  const hasChatActiveRunSignals =
    stopLatchActive ||
    chatSessionRecordActive ||
    loading ||
    hasExecutingToolExecution ||
    (!awaitingUserMessage && chatSessionStreamingActive) ||
    pendingToolApprovalActive ||
    chatSessionPendingApprovalActive ||
    sessionHasPersistedPendingApproval;
  const isChatActive = !wasManuallyStoppedSession && hasChatActiveRunSignals;
  // A team hand-off view read through another computer is read-only: replies and
  // approvals need a direct, paired connection to the computer holding the task.
  const handoffRelayed = Boolean(currentSession?.sessionContext?.handoffRelayDeviceId);
  const nativeHistoryReadOnly = currentSession?.sessionContext?.nativeHistoryReadOnly === true || handoffRelayed;
  const canSend = !nativeHistoryReadOnly && canSendChatMessage({
    loading,
    queueing,
    awaitingUserMessage,
    wasManuallyStoppedSession,
  });
  const hasOlderHistory = Boolean(
    activeHistoryState?.hasOlderMessages || activeHistoryState?.hasOlderToolExecutions
  );
  const loadingOlderHistory = activeHistoryState?.loadingOlder === true;

  const rawTimelineStreamingText = streamingOutput;
  const rawTimelineStreamingTextIsSyntheticFiller = false;
  const getStreamFromStore = useLiveStreamStore(state => state.getStream);

  const [requestedVoiceMode, setRequestedVoiceMode] = useState(
    () => CHAT_VOICE_MODE_ENABLED && mode === 'voice'
  );
  const isVoiceMode = CHAT_VOICE_MODE_ENABLED && requestedVoiceMode;
  const reportedFirstChatText = useRef<string | null>(null);
  useEffect(() => {
    if (!rawTimelineStreamingText || !sessionId || isVoiceMode) {
      reportedFirstChatText.current = null;
      return;
    }
    if (reportedFirstChatText.current === sessionId) return;
    reportedFirstChatText.current = sessionId;
    reportDevVoice('chat-first-text-rendered');
  }, [rawTimelineStreamingText, sessionId, isVoiceMode]);
  const appliedVoiceModePropRef = useRef(mode);
  const voiceModePropChanged = appliedVoiceModePropRef.current !== mode;
  const setIsVoiceMode: Dispatch<SetStateAction<boolean>> = useCallback(next => {
    if (!CHAT_VOICE_MODE_ENABLED) {
      setRequestedVoiceMode(false);
      return;
    }
    setRequestedVoiceMode(next);
  }, []);
  const voiceModeTransitioningRef = useRef(false);
  const [isMicMuted, setIsMicMuted] = useState(false);
  const autoApproveOverrideRef = useRef<{
    value: boolean;
    timestamp: number;
  } | null>(null);
  const lastAutoApproveAuthAtRef = useRef(0);
  const voiceModeOverrideRef = useRef<{
    value: boolean;
    timestamp: number;
  } | null>(null);
  useEffect(() => {
    if (!voiceModePropChanged) return;
    appliedVoiceModePropRef.current = mode;
    const nextVoiceMode = CHAT_VOICE_MODE_ENABLED && mode === 'voice';
    voiceModeOverrideRef.current = { value: nextVoiceMode, timestamp: Date.now() };
    setRequestedVoiceMode(nextVoiceMode);
  }, [mode, voiceModePropChanged]);

  const [shareUserActionsWithAgent, setShareUserActionsWithAgent] = useState(true);
  const [autopilotConfirmOpen, setAutopilotConfirmOpen] = useState(false);
  const autopilotConfirmResolverRef = useRef<((value: boolean) => void) | null>(null);
  const skipIntroOnToggleRef = useRef(false);
  const systemChatProvider = useProviderSettingsStore(state => state.chatProvider);
  const configuredVoiceProvider: string | undefined = resolvedApiAgent?.providerSettings?.chatProvider ?? agent?.providerSettings?.chatProvider;
  useEffect(() => {
    if (!isPrivateNativeRuntimeView() && (!configuredVoiceProvider || configuredVoiceProvider === 'system'))
      void useProviderSettingsStore.getState().refresh().catch(() => {});
  }, [configuredVoiceProvider, employeeId]);
  // The execution harness is always Codex; the saved account provider owns voice.
  const sessionVoiceProvider: string | undefined = currentSession?.sessionContext?.providerSettings?.chatProvider;
  const effectiveVoiceProvider = sessionVoiceProvider && sessionVoiceProvider !== 'system'
    ? sessionVoiceProvider : configuredVoiceProvider;
  const catalogVoiceAvailable = useCodexVoiceAvailability(
    !effectiveVoiceProvider || effectiveVoiceProvider === 'system' ? systemChatProvider : effectiveVoiceProvider,
    mobileNativeRuntimeVoiceAvailable(),
    employeeId,
    currentSession?.sessionContext?.providerSettings?.chatEndpointId ??
      resolvedApiAgent?.providerSettings?.chatEndpointId ?? agent?.providerSettings?.chatEndpointId,
    effectiveRemoteDeviceId ?? null
  );
  const launchScope = getMobileVoiceLaunchScope(employeeId);
  const launchDeviceId = launchScope?.deviceId;
  const launchAccount = launchScope?.account;
  const mobileVoiceLaunch = useMemo(() => {
    if (!isVoiceMode || !launchDeviceId || !launchAccount || launchDeviceId !== effectiveRemoteDeviceId) return;
    return readMobileVoiceLaunch({ employeeId, deviceId: launchDeviceId, account: launchAccount }, sessionId);
  }, [isVoiceMode, launchDeviceId, launchAccount, effectiveRemoteDeviceId, employeeId, sessionId]);
  const nativeVoiceScope = launchDeviceId && launchAccount && sessionId && launchDeviceId === effectiveRemoteDeviceId
    ? JSON.stringify([launchDeviceId, launchAccount, getRemoteSessionId(), employeeId, sessionId])
    : null;
  const [confirmedNativeVoiceScope, setConfirmedNativeVoiceScope] = useState<string | null>(null);
  // A successful native negotiation is evidence for this exact chat while
  // its account catalog refreshes. Each new call still requires server admission.
  // A hosted iPhone chat can mount before its protected read binds the device.
  // Starting with a null device would be cancelled by that binding, after the
  // dialog had already consumed its Voice transition.
  const waitingForMobileVoiceDevice = isMobileEmbeddedPublicChat && routeHasExistingChatSession &&
    Boolean(remoteRouteDeviceId) && !isPrivateNativeRuntimeView() && !effectiveRemoteDeviceId;
  const voiceAvailable = !waitingForMobileVoiceDevice && (catalogVoiceAvailable || Boolean(mobileVoiceLaunch) ||
    Boolean(nativeVoiceScope && confirmedNativeVoiceScope === nativeVoiceScope));
  // Capability discovery starts unavailable and can fail transiently. Keep the
  // selected scene mounted; the existing voice hook remains disabled until the
  // account advertises voice capability. A loading check must not erase mode.

  const setPreferredUIMode = useProviderSettingsStore(state => state.setPreferredUIMode);
  const remoteCameraControlsRef = useRef<RemoteCameraApprovalControls | null>(null);
  const localOptimisticTextMessageTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>(
    {}
  );
  const [localOptimisticTextMessages, setLocalOptimisticTextMessages] = useState<
    Array<{ sessionId: string; message: SessionMessage }>
  >([]);
  const normalizeLocalUserMessageContent = useCallback((content: unknown): string => {
    if (typeof content !== 'string') {
      return '';
    }
    return stripPastedTags(stripSystemPromptPrefix(content)).replace(/\s+/g, ' ').trim();
  }, []);
  const addLocalOptimisticTextMessage = useCallback(
    (sessionId: string, text: string, existingClientMessageId?: string | null): string | null => {
      const trimmed = text.trim();
      if (!sessionId || !trimmed) {
        return null;
      }
      const clientMessageId =
        typeof existingClientMessageId === 'string' && existingClientMessageId.trim().length > 0
          ? existingClientMessageId.trim()
          : `local-optimistic-${sessionId}-${Date.now().toString(36)}`;
      const message: SessionMessage = withLocalUserMessageIdentity({
        clientMessageId,
        role: 'user',
        content: trimmed,
        timestamp: new Date(),
        status: 'queued',
        metadata: {
          source: 'local_optimistic_text_send',
        },
      });
      setLocalOptimisticTextMessages(prev => {
        if (
          prev.some(
            entry =>
              entry.sessionId === sessionId && entry.message.clientMessageId === clientMessageId
          )
        ) {
          return prev;
        }
        return [...prev, { sessionId, message }];
      });
      const existingTimer = localOptimisticTextMessageTimersRef.current[clientMessageId];
      if (existingTimer) {
        clearTimeout(existingTimer);
      }
      localOptimisticTextMessageTimersRef.current[clientMessageId] = setTimeout(() => {
        delete localOptimisticTextMessageTimersRef.current[clientMessageId];
        setLocalOptimisticTextMessages(prev =>
          prev.filter(entry => entry.message.clientMessageId !== clientMessageId)
        );
      }, 120_000);
      return clientMessageId;
    },
    []
  );
  useEffect(
    () => () => {
      Object.values(localOptimisticTextMessageTimersRef.current).forEach(timer => {
        clearTimeout(timer);
      });
      localOptimisticTextMessageTimersRef.current = {};
    },
    []
  );

  const sessionTitleSource = currentSession ?? initialSession;
  const linkedTaskId = resolveSessionTaskId(sessionTitleSource);
  const handoffConversation = conversationFromStore ?? sessionTitleSource;
  const handoffTarget = handoffConversation?.sessionContext?.reassignmentTarget;
  const handoffTaskId = resolveSessionTaskId(handoffConversation);
  const handoffSessionId = handoffTarget?.sessionId;
  const handoffEmployeeId = handoffTarget?.employeeId;
  const handoffDeviceId = handoffTarget?.deviceId;
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);
  const [handoffRetry, setHandoffRetry] = useState(0);
  useEffect(() => {
    if (!isOpen || nativeHistoryReadOnly || !handoffSessionId || !handoffEmployeeId || !handoffDeviceId ||
        !handoffTaskId || !conversationSessionKey || !effectiveRemoteDeviceId || !employeeId) return;
    const controller = new AbortController();
    setHandoffNotice(null);
    void followOpenTaskReassignment(
      { sessionId: conversationSessionKey, deviceId: effectiveRemoteDeviceId, employeeId },
      { sessionId: handoffSessionId, deviceId: handoffDeviceId, employeeId: handoffEmployeeId },
      handoffTaskId,
      controller.signal
    ).then(opened => {
      if (!opened && !controller.signal.aborted) {
        setHandoffNotice('This task moved. You’re still viewing the original chat.');
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      // Say where the task went instead of leaving this stale source chat looking current.
      const name = (deviceId: string) => (peekRemoteDeviceInventory() as {
        devices?: Array<{ deviceId: string; deviceName: string }> } | null | undefined)?.devices
        ?.find(device => device.deviceId === deviceId)?.deviceName;
      setHandoffNotice(error instanceof HandoffUnreachableError
        ? describeUnreachableHandoff(error, name)
        : `This task moved to ${handoffConversation?.sessionContext?.reassignmentTarget?.name || name(handoffDeviceId) ||
          'another computer'}, and it could not be opened from here. Retry, or open it from a computer you are verified with.`);
    });
    return () => controller.abort();
  }, [isOpen, nativeHistoryReadOnly, handoffSessionId, handoffEmployeeId, handoffDeviceId, handoffTaskId,
    conversationSessionKey, effectiveRemoteDeviceId, employeeId, handoffRetry]);
  // The task this chat just completed; its rating step stays until rated.
  const [ratingTaskId, setRatingTaskId] = useState<string | null>(null);
  const {
    data: persistedTaskMetadata,
    isPending: taskMetadataPending,
    refetch: refreshReviewStatus,
    applyTaskState,
  } = usePersistedTaskMetadata({
    taskId: linkedTaskId,
    sessionId: sessionTitleSource?.id ?? sessionId,
    employeeId,
    deviceId: effectiveRemoteDeviceId,
  });
  const persistedTaskTitle = persistedTaskMetadata?.title ?? '';
  const savedTaskContext = sessionTitleSource?.sessionContext;
  const embeddedTaskMetadata = readPersistedTaskPresentationMetadata(
    savedTaskContext && 'task' in savedTaskContext ? savedTaskContext.task : null
  );
  const closedTaskStatus = readTaskCompletionStatus(persistedTaskMetadata?.status ? persistedTaskMetadata : embeddedTaskMetadata);
  const baseSessionTitle = useMemo(() => {
    if (!sessionTitleSource) {
      return '';
    }
    const resolved = resolveConversationDisplayTitle({
      title: sessionTitleSource.title,
      persistedTaskTitle,
      sessionContext: sessionTitleSource.sessionContext,
      messages: sessionTitleSource.messages,
      taskId: linkedTaskId,
      fallback: persistedTaskTitle,
    }).title;
    return stripPastedTags(resolved).replace(/\s+/g, ' ').trim();
  }, [linkedTaskId, persistedTaskTitle, sessionTitleSource]);
  const settingsSessionId = useMemo(
    () =>
      currentSession?.id ??
      sessionId ??
      initialSession?.id ??
      (employeeId ? `agent:${employeeId}` : null),
    [currentSession?.id, initialSession?.id, sessionId, employeeId]
  );
  const updateSettingsSession = useChatSettingsStore(state => state.updateSession);
  const storedShowHiddenMessages = useChatSettingsStore(state =>
    settingsSessionId ? (state.sessions[settingsSessionId]?.showHiddenMessages ?? false) : false
  );
  const showHiddenMessages = props.showHiddenMessagesOverride ?? storedShowHiddenMessages;
  const reasoningDialogSessionKey =
    sessionId ?? currentSession?.id ?? initialSession?.id ?? `pending-session-${employeeId}`;
  const voiceReasoningDialogOpen = useVoiceSessionStore(
    state => state.sessions[reasoningDialogSessionKey]?.showReasoningDialog ?? false
  );
  const dialogState = useDialogState({
    sessionForTimeline: currentSession ?? initialSession ?? null,
    showHiddenMessages,
    hidePrewarmGreeting,
    voiceReasoningDialogOpen,
    isVoiceMode,
    sessionIdForStreams: sessionId ?? currentSession?.id ?? initialSession?.id ?? null,
    onReasoningDialogClosed: (sessionIdentifier: string) => {
      useVoiceSessionStore.getState().setShowReasoningDialog(sessionIdentifier, false);
    },
  });
  const {
    renameDialogOpen,
    setRenameDialogOpen,
    renameValue,
    setRenameValue,
    renameSubmitting,
    setRenameSubmitting,
    deleteDialogOpen,
    setDeleteDialogOpen,
    showRejectReasonDialog,
    setShowRejectReasonDialog,
    rejectReason,
    setRejectReason,
    isAssistantReasoningOpen,
    assistantReasoningMessages,
    assistantReasoningScrollRef,
    reasoningSelectedTool,
    setReasoningSelectedTool,
    handleCloseAssistantReasoning,
  } = dialogState;
  const effectiveSessionIdForRename = currentSession?.id ?? sessionId ?? null;
  const canRename = Boolean(effectiveSessionIdForRename && allowSessionActions);
  const {
    renameDialogProps,
    handleSaveChatTitle,
    renameSubmitting: renameInProgress,
    displaySessionTitle,
  } = useChatTitleRename({
    employeeId,
    deviceId: effectiveRemoteDeviceId,
    sessionId: effectiveSessionIdForRename,
    sessionTitle: baseSessionTitle,
    reconnectSession,
    showError,
    canRename,
    renameDialogOpen,
    setRenameDialogOpen,
    renameValue,
    setRenameValue,
    renameSubmitting,
    setRenameSubmitting,
  });
  const sessionTitle = useMemo(
    () =>
      typeof displaySessionTitle === 'string'
        ? stripPastedTags(displaySessionTitle).replace(/\s+/g, ' ').trim()
        : '',
    [displaySessionTitle]
  );

  const resolvedWakeWords = wakeWordsProp ?? agent?.wakeWords;

  const availableToolsById = EMPTY_AVAILABLE_TOOLS_BY_ID;

  const { sessionProfileIds, fetchedProfiles } = useSessionProfiles({
    currentSession: currentSession ?? null,
    agentSecurityConfig: agent?.securityConfig as AgentSecurityConfig | undefined,
    availableToolsById,
    isPublicLayout,
  });

  const sessionProfiles = useMemo(
    () => ({
      ...sessionProfileIds,
      browserProfile: fetchedProfiles.browserProfile,
      desktopAppProfile: fetchedProfiles.desktopAppProfile,
    }),
    [sessionProfileIds, fetchedProfiles]
  );
  const normalizeChatSessionId = useCallback((value?: string | null): string | null => {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    const normalized = trimmed.toLowerCase();
    if (
      !trimmed ||
      normalized === 'hidden' ||
      normalized === 'wake-word-summon-listener' ||
      normalized.startsWith('pending-session-')
    ) {
      return null;
    }
    return trimmed;
  }, []);

  const resolveStreamSessionId = useCallback(
    (...candidates: Array<string | null | undefined>): string | null => {
      for (const candidate of candidates) {
        const normalized = normalizeChatSessionId(candidate ?? null);
        if (normalized) {
          return normalized;
        }
      }
      return null;
    },
    [normalizeChatSessionId]
  );
  const isSyntheticStreamOnlySessionId = useCallback(
    (value?: string | null): boolean =>
      normalizeChatSessionId(value)?.startsWith('stream-only-') ?? false,
    [normalizeChatSessionId]
  );

  const previousPublicStreamSessionIdRef = useRef<string | null>(null);
  const voiceServiceActiveSessionId = useVoiceServiceStore(state => state.activeSessionId);
  const voiceServiceActiveEmployeeId = useVoiceServiceStore(state => state.activeEmployeeId);
  const shouldDecoupleScopedChatStreamSession =
    isRemoteScopedPublicLayout &&
    isRemoteScopedWorkspaceChatSurface &&
    !routeHasExistingChatSession;
  const sessionIdForStreams = useMemo(() => {
    const normalizedSessionId = normalizeChatSessionId(sessionId);
    const normalizedCurrent = normalizeChatSessionId(currentSession?.id);
    const normalizedInitial = normalizeChatSessionId(initialSession?.id);
    const concreteChatSessionId = normalizedSessionId ?? normalizedCurrent ?? normalizedInitial;
    const normalizedPublicStreamSessionId = normalizeChatSessionId(publicStreamSessionId);
    if (normalizedPublicStreamSessionId) {
      if (
        concreteChatSessionId &&
        isRemoteScopedWorkspaceChatSurface &&
        isSyntheticStreamOnlySessionId(normalizedPublicStreamSessionId)
      ) {
        if (streamOnlyHasRunningDesktop) {
          previousPublicStreamSessionIdRef.current = normalizedPublicStreamSessionId;
          return normalizedPublicStreamSessionId;
        }
        return concreteChatSessionId;
      }
      previousPublicStreamSessionIdRef.current = normalizedPublicStreamSessionId;
      return normalizedPublicStreamSessionId;
    }
    if (isRemoteScopedWorkspaceStreamSurface && previousPublicStreamSessionIdRef.current) {
      return previousPublicStreamSessionIdRef.current;
    }
    return resolveChatVoiceSessionScope({
      concreteChatSessionId,
      activeVoiceSessionId: normalizeChatSessionId(voiceServiceActiveSessionId),
      activeVoiceEmployeeId: voiceServiceActiveEmployeeId,
      employeeId,
      isLocalDesktop: isElectronDesktopContext(),
      decoupleStreamSession: shouldDecoupleScopedChatStreamSession,
    });
  }, [
    currentSession?.id,
    initialSession?.id,
    isRemoteScopedWorkspaceChatSurface,
    isRemoteScopedWorkspaceStreamSurface,
    isSyntheticStreamOnlySessionId,
    normalizeChatSessionId,
    publicStreamSessionId,
    routeHasExistingChatSession,
    sessionId,
    shouldDecoupleScopedChatStreamSession,
    streamOnlyHasRunningDesktop,
    voiceServiceActiveSessionId,
    voiceServiceActiveEmployeeId,
    employeeId,
  ]);



  const voiceStoreSessionId = useMemo(() => {
    if (sessionIdForStreams) {
      return sessionIdForStreams;
    }
    const normalizedCurrent = normalizeChatSessionId(currentSession?.id);
    if (normalizedCurrent) {
      return normalizedCurrent;
    }
    const normalizedInitial = normalizeChatSessionId(initialSession?.id);
    if (normalizedInitial) {
      return normalizedInitial;
    }
    return `pending-session-${employeeId}`;
  }, [
    employeeId,
    currentSession?.id,
    initialSession?.id,
    normalizeChatSessionId,
    sessionIdForStreams,
  ]);

  const analyticsSessionId = useMemo(
    () => sessionIdForStreams ?? currentSession?.id ?? sessionId ?? initialSession?.id ?? null,
    [currentSession?.id, initialSession?.id, sessionId, sessionIdForStreams]
  );
  const analyticsEmployeeId = useMemo(
    () => currentSession?.employeeId ?? initialSession?.employeeId ?? employeeId ?? null,
    [currentSession?.employeeId, initialSession?.employeeId, employeeId]
  );
  const analyticsSurface = useMemo(() => {
    if (isPublicLayout) {
      return 'remote_chat';
    }
    return windowed ? 'desktop_windowed' : 'desktop';
  }, [isPublicLayout, windowed]);
  const analyticsChatMode: 'text' | 'voice' = isVoiceMode ? 'voice' : 'text';

  const trackChatInteraction = useCallback(
    (eventName: string, params?: Record<string, unknown>) => {
      analyticsService.trackEvent(eventName, {
        chat_surface: analyticsSurface,
        chat_mode: analyticsChatMode,
        employee_id: analyticsEmployeeId ?? undefined,
        session_id: analyticsSessionId ?? undefined,
        ...params,
      });
    },
    [analyticsEmployeeId, analyticsChatMode, analyticsSessionId, analyticsSurface]
  );

  const handleRemoteCameraRequest = useCallback(
    (_request: RemoteCameraRequest) => {
      trackChatInteraction('chat_camera_capture_requested', {
        source: 'remote_camera_prompt',
      });
      const controls = remoteCameraControlsRef.current;
      if (!controls) {
        trackChatInteraction('chat_camera_capture_failed', {
          source: 'remote_camera_prompt',
          reason: 'controls_unavailable',
        });
        showError(t('chat.dialogErrors.cameraControlsUnavailable'));
        return;
      }
      void controls
        .approvePendingRequest()
        .then(() => {
          trackChatInteraction('chat_camera_capture_started', {
            source: 'remote_camera_prompt',
          });
        })
        .catch((error: unknown) => {
          console.error('[ChatDialog] Failed to auto-start remote camera capture:', error);
          trackChatInteraction('chat_camera_capture_failed', {
            source: 'remote_camera_prompt',
            reason: 'auto_start_failed',
          });
          showError(t('chat.dialogErrors.unableStartCameraCapture'));
        });
    },
    [showError, t, trackChatInteraction]
  );

  const handleRemoteCameraError = useCallback(
    (error: string) => {
      trackChatInteraction('chat_camera_capture_failed', {
        source: 'remote_camera_prompt',
        reason: error ? 'camera_error' : 'camera_unavailable',
      });
      showError(error || t('chat.dialogErrors.unableAccessCamera'));
    },
    [showError, t, trackChatInteraction]
  );

  const handleRemoteCameraApprovalControls = useCallback(
    (controls: RemoteCameraApprovalControls | null) => {
      remoteCameraControlsRef.current = controls;
    },
    []
  );

  useEffect(() => {
    if (
      !isVoiceMode ||
      sessionIdForStreams ||
      voiceModeTransitioningRef.current
    ) {
      return;
    }
    let cancelled = false;
    void (async () => {
      const ensuredSessionId = await ensureSessionForVoice();
      if (cancelled || !ensuredSessionId) {
        return;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ensureSessionForVoice, isVoiceMode, sessionIdForStreams]);

  const {
    effectivePendingApproval,
    setShowAvatarApprovalDialog,
    dismissApproval,
    clearStickyApproval,
    approvalLoadingState,
    shouldShowApprovalDialog,
    approvalRequestText,
    approvalMockExecution,
    approvalPreview,
    handleAvatarApproveTool,
    handleAvatarViewApprovalDetails,
  } = useToolApprovalUI({
    pendingToolApproval,
    approvingToolId,
    rejectingToolId,
    isVoiceMode,
    autoApproveTools,
    // Approvals are decided on the card in the chat; the full dialog opens from Details.
    autoOpenApprovalDialog: false,

    liveStreams,
    sessionIdForStreams,
    approvalOwnerSessionId:
      normalizeChatSessionId(storeSessionKey) ??
      normalizeChatSessionId(currentSession?.id) ??
      normalizeChatSessionId(sessionId) ??
      normalizeChatSessionId(initialSession?.id),
    getStreamFromStore,
    handleApproveTool,
    onApprovalDialogShown: approval => {
      trackChatInteraction('chat_tool_approval_shown', {
        approval_id: approval.id,
        tool_name: approval.tool?.name ?? approval.tool?.presentation?.resolvedToolId ?? undefined,
      });
    },
  });
  const approvalResourceFromSnapshot = effectivePendingApproval && !effectivePendingApproval.approvalResource
    ? [conversationFromStore, currentSession, initialSession]
        .filter(snapshot => snapshot && snapshot.id === effectivePendingApproval.sessionId)
        .flatMap(snapshot => snapshot?.pendingApprovals ?? [])
        .find(approval => approval.id === effectivePendingApproval.id && approval.status === 'pending' && approval.approvalResource)
        ?.approvalResource
    : undefined;
  const shouldVoiceShowLoading = loading && effectivePendingApproval?.status !== 'pending';
  const inlineApproval = isNativeApprovalPausedAction(effectivePendingApproval) && effectivePendingApproval.status === 'pending'
    ? effectivePendingApproval : null;
  const pendingApprovalCard = inlineApproval ? (
    <ApprovalCard
      approval={inlineApproval}
      belowActions={conversationFromStore && conversationFromStore.id === inlineApproval.sessionId &&
        conversationFromStore.employeeId === inlineApproval.employeeId &&
        (!effectiveRemoteDeviceId || conversationFromStore.sessionContext?.deviceId === effectiveRemoteDeviceId)
        ? <OtherChatRequests current={inlineApproval} requests={pendingApprovalItems(conversationFromStore, {
            sessionId: conversationFromStore.id,
            employeeId: conversationFromStore.employeeId,
          }).map(item => item.approval).filter(request => !wasResolvedApproval(request.id))} />
        : undefined}
      question={approvalRequestText || resolvePendingApprovalRequest(inlineApproval) || 'Approve this action?'}
      preview={approvalPreview}
      canDecide
      busy={approvalLoadingState.isApproving ? 'approve' : approvalLoadingState.isRejecting ? 'reject' : null}
      onApprove={() => {
        trackChatInteraction('chat_tool_approved', { approval_id: inlineApproval.id, tool_name: inlineApproval.tool?.name ?? undefined, surface: 'inline_card' });
        void handleApproveTool(inlineApproval.id, { pendingApproval: inlineApproval });
      }}
      onReject={reason => {
        trackChatInteraction('chat_tool_rejected', { approval_id: inlineApproval.id, surface: 'inline_card' });
        void handleRejectTool(inlineApproval.id, reason, inlineApproval);
      }}
      onDetails={handleAvatarViewApprovalDetails}
    />
  ) : null;

  const { requestToolRejection, rejectReasonDialog } = useRejectReasonDialog({
    showRejectReasonDialog,
    setShowRejectReasonDialog,
    rejectReason,
    setRejectReason,
    effectivePendingApproval,
    approvalLoadingState,
    handleRejectTool,
    onRejectionComplete: clearStickyApproval,
  });

  const toolSummary = useToolSummary({
    executions: currentSession?.toolExecutions ?? [],
    availableToolsById,
    agentToolIds: (agent?.toolIds as string[] | undefined) ?? undefined,
    sessionToolIds: (currentSession?.sessionContext?.toolIds as string[] | undefined) ?? undefined,
    isRemoteMcpChannel: currentSession?.sessionContext?.channel === 'remote-mcp' || isPublicLayout,
  });
  useAutoApproveSync({
    isOpen,
    initialAutopilotEnabled,
    autoApproveTools,
    setAutoApproveTools,
    autoApproveOverrideRef,
    currentSessionId: currentSession?.id ?? null,
    currentSessionAutoApproveTools: currentSession?.sessionContext?.autoApproveTools,
    employeeId,
    updateLocalSessionContext,
  });

  useEffect(() => {
    setShareUserActionsWithAgent(true);
  }, [currentSession?.id]);
  const [voiceTranscription, setVoiceTranscription] = useState<string | null>(null);
  const [lastUserMessage, setLastUserMessage] = useState<string | null>(null);
  const [isWakeWordListening, setIsWakeWordListening] = useState(false);
  const greetingTrigger = 0;
  const lastUserMessageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceTranscriptionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSpeakingDurationMsRef = useRef<number>(0);
  const llmChunkBufferRef = useRef<string>('');
  const llmChunkSessionRef = useRef<string | null>(null);
  const spokenAssistantTimelineRef = useRef<Record<string, { text: string; updatedAt: number }>>(
    {}
  );

  const appendSpokenAssistantToTimeline = useCallback(
    (
      targetSessionId: string | null,
      text: string,
      options?: {
        timestamp?: number;
        source?: string;
      }
    ) => {
      const trimmed = text.trim();
      if (!targetSessionId || !trimmed) {
        return;
      }

      const normalized = trimmed.replace(/\s+/g, ' ').trim().toLowerCase();
      const now = options?.timestamp ?? Date.now();
      const recent = spokenAssistantTimelineRef.current[targetSessionId];
      if (recent?.text === normalized && now - recent.updatedAt < 60_000) {
        return;
      }

      const storeConversation = useSessionConversationStore
        .getState()
        .getConversation(
          targetSessionId,
          effectiveRemoteDeviceId ? { deviceId: effectiveRemoteDeviceId, employeeId } : undefined
        );
      const candidateConversations = [storeConversation, currentSession, initialSession];
      const alreadyVisible = candidateConversations.some(conversation =>
        (conversation?.messages ?? []).some(message => {
          if (message.role !== 'assistant' || message.hidden === true) {
            return false;
          }
          const content =
            typeof message.content === 'string'
              ? message.content.replace(/\s+/g, ' ').trim().toLowerCase()
              : '';
          return content === normalized;
        })
      );
      if (alreadyVisible) {
        spokenAssistantTimelineRef.current[targetSessionId] = {
          text: normalized,
          updatedAt: now,
        };
        return;
      }

      const timestamp = new Date(now);
      const clientMessageId = `voice-assistant-${targetSessionId}-${now}-${normalized
        .slice(0, 24)
        .replace(/[^a-z0-9]+/g, '-')}`;
      const message: SessionMessage = {
        role: 'assistant',
        content: trimmed,
        timestamp,
        sessionId: targetSessionId,
        messageType: 'message',
        clientMessageId,
        metadata: {
          fromVoiceSpeech: true,
          messageType: 'message',
          source: options?.source ?? 'voice_speech',
        },
      };

      appendMessageToSessionEvents(targetSessionId, message);
      useSessionConversationStore.getState().appendMessage(targetSessionId, message, {
        employeeId,
        deviceId: effectiveRemoteDeviceId,
      });
      setCurrentSession(prev => {
        if (!prev || prev.id !== targetSessionId) {
          return prev;
        }
        const messages = prev.messages ?? [];
        if (
          messages.some(existing => {
            const content =
              typeof existing.content === 'string'
                ? existing.content.replace(/\s+/g, ' ').trim().toLowerCase()
                : '';
            return existing.role === 'assistant' && content === normalized;
          })
        ) {
          return prev;
        }
        return {
          ...prev,
          messages: [...messages, message],
          lastActivity: timestamp,
        };
      });
      spokenAssistantTimelineRef.current[targetSessionId] = {
        text: normalized,
        updatedAt: now,
      };
    },
    [appendMessageToSessionEvents, currentSession, initialSession, setCurrentSession]
  );

  const [windowFocused, setWindowFocused] = useState(() =>
    isElectronDesktopShell() ? true : typeof document !== 'undefined' ? document.hasFocus() : true
  );

  useEffect(() => {
    if (isElectronDesktopShell()) {
      setWindowFocused(true);
      return;
    }
    const handleFocus = () => setWindowFocused(true);
    const handleBlur = () => setWindowFocused(false);
    const handleVisibilityChange = () => {
      setWindowFocused(document.visibilityState === 'visible' && document.hasFocus());
    };

    window.addEventListener('focus', handleFocus);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const {
    selectedAudioDeviceId,
    selectedAudioOutputDeviceId,
    handleAudioDeviceSelect,
    handleAudioOutputDeviceSelect,
  } = useChatAudioControls();

  const {
    queueAudio: queueTTSAudio,
    queueAudioAndWait: queueTTSAudioAndWait,
    stopPlayback: stopTTSPlayback,
    isPlaying: isTTSPlaying,
    audioLevel: ttsAudioLevel,
    setVolume: setTTSVolume,
    volume: ttsVolume,
  } = useVoicePlayback({
    debug: true,
    disabled: !isVoiceMode && !windowed && !windowFocused,
    outputDeviceId: selectedAudioOutputDeviceId,
    onPlaybackStart: () => {
      if (sessionIdForStreams) {
        updateAudioStartTime(sessionIdForStreams, Date.now());
      }
    },
  });

  const bargeInUntilRef = useRef<number>(0);
  const partialCommitTimerRef = useRef<number | null>(null);
  const lastPartialRef = useRef<string>('');
  const earlyCommitRef = useRef<{ text: string; timestamp: number } | null>(null);
  const lastTranscriptionRef = useRef<{
    text: string;
    timestamp: number;
  } | null>(null);
  const intentResolvedTranscriptionRef = useRef<string | null>(null);

  const playTTSAudioFromUrl = useCallback(
    async (audioPath: string) => {
      if (Date.now() < bargeInUntilRef.current) return;

      const resolved =
        resolveSessionAssetSrc([audioPath]) ??
        (audioPath.startsWith('/session-assets/') ? audioPath : null);
      if (!resolved) {
        console.warn('[playTTSAudioFromUrl] Unable to resolve audio path', { audioPath });
        return;
      }

      try {
        const audioBuffer = await fetchArrayBufferWithSignedHeaders(resolved);
        await queueTTSAudioAndWait(audioBuffer);
      } catch (err) {
        console.error('[playTTSAudioFromUrl] Error:', err);
      }
    },
    [queueTTSAudioAndWait]
  );

  // Realtime endpointing dispatches through the canonical chat handler on every platform.
  const voiceServerLoopEnabled = false;

  const showVoiceAvatarToggle = false;
  const [avatarVisible, setAvatarVisible] = useState(false);
  const avatarDefaults = useMemo(() => defaultStorybookForEmployee(resolvedAgentName, agent?.providerSettings?.voiceGender), [resolvedAgentName, agent?.providerSettings?.voiceGender]);
  const { settings: avatarSettings, run: runAvatarTool } = useStorybook(
    sessionIdForStreams ? { employeeId, sessionId: sessionIdForStreams, deviceId: effectiveRemoteDeviceId } : null,
    isVoiceMode && avatarVisible,
    avatarDefaults
  );
  const avatarScopeKey = JSON.stringify([employeeId, sessionIdForStreams, effectiveRemoteDeviceId]);
  const avatarVisibilityScope = useRef({ key: avatarScopeKey, voice: isVoiceMode });
  useEffect(() => {
    const previous = avatarVisibilityScope.current;
    if (previous.key !== avatarScopeKey || previous.voice !== isVoiceMode) setAvatarVisible(false);
    avatarVisibilityScope.current = { key: avatarScopeKey, voice: isVoiceMode };
  }, [avatarScopeKey, isVoiceMode]);
  const avatarMonitorActive = isVoiceMode && avatarVisible && Boolean(avatarSettings.background.monitor || avatarSettings.background.mobile?.monitor);
  const avatarPresentation = useRef<{
    key: string;
    enabled: boolean;
    run: typeof runAvatarTool;
    cleanup?: ReturnType<typeof setTimeout>;
  } | null>(null);
  useEffect(() => {
    const previous = avatarPresentation.current;
    if (previous?.cleanup) clearTimeout(previous.cleanup);
    if (previous?.key !== avatarScopeKey && previous?.enabled) {
      void previous.run({ action: 'set_enabled', enabled: false }).catch(() => {});
    }
    const enabled = isVoiceMode && avatarVisible;
    // Refresh reruns effects with preserved state. Publish only real mode/scope changes.
    if (sessionIdForStreams && (
      previous?.key === avatarScopeKey ? previous.enabled !== enabled : enabled
    )) void runAvatarTool({ action: 'set_enabled', enabled }).catch(() => {});
    const presentation = { key: avatarScopeKey, enabled, run: runAvatarTool } as NonNullable<typeof avatarPresentation.current>;
    avatarPresentation.current = presentation;
    return () => {
      // A same-instance setup cancels this during Refresh/StrictMode. A real unmount
      // still clears the hint through the original, explicitly scoped avatar tool.
      presentation.cleanup = setTimeout(() => {
        if (avatarPresentation.current === presentation && presentation.enabled) {
          void presentation.run({ action: 'set_enabled', enabled: false }).catch(() => {});
          presentation.enabled = false;
        }
      }, 0);
    };
  }, [runAvatarTool, avatarScopeKey, sessionIdForStreams, isVoiceMode, avatarVisible]);
  // Voice is selected from the authorized employee's provider and gender flag.
  // Avatar state and team cosmetics must not block microphone negotiation.
  const resolveVoiceProviderSettings = useCallback(
    async () => {
      // The signed-in mobile renderer already has the selected employee's
      // settings. Native Voice negotiates with the chat's original model owner.
      const nativeVoice = typeof window === 'undefined' ? undefined : window.__AGLIT_NATIVE_REALTIME_VOICE__;
      const latest = typeof nativeVoice?.start === 'function' && resolvedApiAgent?.id === employeeId
        ? resolvedApiAgent
        : (await agentSettingsAction('overview', employeeId, undefined, effectiveRemoteDeviceId ?? undefined)).agent;
      const settings = { ...agent?.providerSettings, ...resolvedApiAgent?.providerSettings,
        ...latest?.providerSettings, ...currentSession?.sessionContext?.providerSettings };
      // Name settings own gender. A mounted chat must not retain an older copy.
      return { ...settings, voiceGender: latest?.providerSettings?.voiceGender ?? settings.voiceGender };
    },
    [employeeId, effectiveRemoteDeviceId, agent?.providerSettings, resolvedApiAgent?.id, resolvedApiAgent?.providerSettings, currentSession?.sessionContext?.providerSettings]
  );

  const [voiceInputDetected, setVoiceInputDetected] = useState(false);
  const [avatarInputActivityAt, setAvatarInputActivityAt] = useState(0);
  useEffect(() => { setVoiceInputDetected(false); setAvatarInputActivityAt(0); }, [isVoiceMode, employeeId, sessionIdForStreams]);
  const {
    recordingState,
    speakText: speakOAuthText,
    audioLevel: micAudioLevel,
    outputAudioLevel,
    startRecording,
    stopRecording,
    setIdle,
    error: voiceError,
    speakerSegments,
    lastSpeakingDurationMs, // Duration of last speech segment for message display timing
    isWebSocketConnected,
    isWebSocketTTSPlaying, // TTS streaming via WebSocket (separate from file-based TTS)
    disconnectWebSocket,
    sendTextMessage: sendTextMessageViaWs, // Send text through voice websocket for TTS
  } = useOAuthRealtimeVoice({
    sessionId: sessionIdForStreams ?? '',
    employeeId, // Required prop - validation is done before starting voice mode
    agentName: resolvedAgentName, // For intent classification context
    providerSettings: mobileVoiceLaunch ? {
      ...mobileVoiceLaunch.settings,
      ...currentSession?.sessionContext?.providerSettings,
      voiceGender: mobileVoiceLaunch.settings?.voiceGender ?? currentSession?.sessionContext?.providerSettings?.voiceGender,
    } : agent?.providerSettings,
    resolveProviderSettings: mobileVoiceLaunch ? undefined : resolveVoiceProviderSettings,
    takePreparedMobileVoice: mobileVoiceLaunch ? targetSessionId => {
      const launch = readMobileVoiceLaunch(getMobileVoiceLaunchScope(employeeId), targetSessionId);
      if (launch === mobileVoiceLaunch) return consumeMobileVoiceLaunch(launch);
    } : undefined,
    onNativeVoiceReady: () => setConfirmedNativeVoiceScope(nativeVoiceScope),
    ttsVoiceOverride: agent?.providerSettings?.ttsVoice ?? null,
    ttsSpeedOverride: agent?.providerSettings?.ttsSpeed ?? null,
    deviceId: selectedAudioDeviceId, // User-selected microphone
    runtimeDeviceId: effectiveRemoteDeviceId,
    debug: false,
    disabled: !voiceAvailable,
    isTTSPlaying, // Pause audio capture while TTS is playing to avoid echo
    serverLoop: voiceServerLoopEnabled,
    wakeWords: resolvedWakeWords, // Prefer prop (from overlay init) over agent config
    summonedViaWakeWord,
    onRealtimeTranscript: text => {
      if (text.trim()) { setVoiceInputDetected(true); setAvatarInputActivityAt(Date.now()); }
      setVoiceTranscription(text.trim() || null);
    },
    onRealtimeTurn: text => {
      if (text.trim()) { setVoiceInputDetected(true); setAvatarInputActivityAt(Date.now()); }
      const trimmed = text.trim();
      if (!trimmed) return;
      setVoiceTranscription(trimmed);
      // Endpointing and duplicate event IDs are owned by the OpenAI transport.
      // Every completed user turn enters canonical durable delivery directly.
      if (isVoiceModeRef.current) {
        void sendVoiceMessage(trimmed).catch(error => {
          console.warn('[Browser voice] Message dispatch failed', {
            name: error instanceof Error ? error.name : 'UnknownError',
          });
        });
      } else {
        setMessage(previous => previous + (previous.trim() ? ' ' : '') + trimmed);
      }
    },
    onTranscription: text => {
      if (text.trim()) { setVoiceInputDetected(true); setAvatarInputActivityAt(Date.now()); }
      const trimmed = text.trim();
      if (!trimmed || trimmed.length < 2) {
        return;
      }
      const suppressSend =
        isElectronDesktopContext() &&
        (intentResolvedTranscriptionRef.current === trimmed ||
          intentResolvedTranscriptionRef.current === text);
      if (suppressSend) {
        intentResolvedTranscriptionRef.current = null;
      }
      const now = Date.now();
      const lastTranscription = lastTranscriptionRef.current;
      if (
        isLegacyDuplicateVoiceTranscript(
          lastTranscription,
          trimmed,
          now,
          isElectronDesktopContext()
        )
      ) {
        return;
      }
      lastTranscriptionRef.current = { text: trimmed, timestamp: now };
      if (partialCommitTimerRef.current !== null) {
        window.clearTimeout(partialCommitTimerRef.current);
        partialCommitTimerRef.current = null;
      }
      bargeInUntilRef.current = 0;
      setVoiceTranscription(trimmed);
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
      }
      const speakingDuration = lastSpeakingDurationMsRef.current;
      const displayTimeMs = Math.min(10000, Math.max(3000, speakingDuration + 1000));
      voiceTranscriptionTimerRef.current = setTimeout(() => {
        setVoiceTranscription(null);
      }, displayTimeMs);
      const normalizedFinal = normalizeSpokenText(trimmed);
      const earlyCommit = earlyCommitRef.current;
      if (isElectronDesktopContext() && earlyCommit) {
        const normalizedEarly = normalizeSpokenText(earlyCommit.text);
        if (
          Date.now() - earlyCommit.timestamp < 5000 &&
          (normalizedFinal.startsWith(normalizedEarly) ||
            normalizedEarly.startsWith(normalizedFinal))
        ) {
          earlyCommitRef.current = null;
          return;
        }
      }
      if (voiceServerLoopEnabled) {
        const activeSessionId = sessionIdForStreams ?? null;
        if (activeSessionId) {
          markSessionActive(activeSessionId, {
            employeeId,
            agentName: resolvedAgentName,
            lastActivity: Date.now(),
            isStreaming: true,
            prewarm: false,
          });
          updateLocalSessionContext(activeSessionId, {
            awaitingUserMessage: false,
            hiddenUntilUserMessage: false,
          });
        }
      }
      if (!voiceServerLoopEnabled && !suppressSend) {
        if (isVoiceModeRef.current) {
          void sendVoiceMessage(trimmed);
        } else {
          setMessage(prev => {
            const separator = prev.trim() ? ' ' : '';
            return prev + separator + trimmed;
          });
        }
      }
    },
    onPartialTranscription: text => {
      if (text.trim()) { setVoiceInputDetected(true); setAvatarInputActivityAt(Date.now()); }
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }
      setVoiceTranscription(trimmed);
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
        voiceTranscriptionTimerRef.current = null;
      }
      lastPartialRef.current = trimmed;
      if (partialCommitTimerRef.current !== null) {
        window.clearTimeout(partialCommitTimerRef.current);
        partialCommitTimerRef.current = null;
      }
      // OpenAI owns completed-turn boundaries. Display partial recognition but never
      // run the legacy Cartesia timer that submits unfinished words as a separate turn.
      if (!isElectronDesktopContext() || !shouldEndpointPartial(trimmed)) {
        return;
      }
      partialCommitTimerRef.current = window.setTimeout(() => {
        partialCommitTimerRef.current = null;
        if (lastPartialRef.current !== trimmed) {
          return;
        }
        if (Date.now() < bargeInUntilRef.current) {
          return;
        }
        earlyCommitRef.current = { text: trimmed, timestamp: Date.now() };
        if (!voiceServerLoopEnabled && isVoiceModeRef.current) {
          void sendVoiceMessage(trimmed);
        }
      }, EARLY_ENDPOINT_DEBOUNCE_MS);
    },
    onTTSAudio: buffer => {
      queueTTSAudio(buffer);
    },
    onEvent: event => {
      const eventSessionId =
        typeof (event as { sessionId?: string }).sessionId === 'string'
          ? ((event as { sessionId?: string }).sessionId ?? null)
          : typeof (event as { data?: { sessionId?: string } }).data?.sessionId === 'string'
            ? ((event as { data?: { sessionId?: string } }).data?.sessionId ?? null)
            : null;
      const activeVoiceSessionId = eventSessionId ?? sessionIdForStreams ?? null;
      if (event.type === 'live_stream_event') {
        const envelope = event as {
          sessionId?: string;
          employeeId?: string;
          event?: LiveStream | null;
        };
        const liveEvent = envelope.event;
        if (liveEvent) {
          const targetSessionId =
            typeof envelope.sessionId === 'string' && envelope.sessionId.trim().length > 0
              ? envelope.sessionId.trim()
              : activeVoiceSessionId;
          const targetEmployeeId =
            typeof envelope.employeeId === 'string' && envelope.employeeId.trim().length > 0
              ? envelope.employeeId.trim()
              : employeeId;
          if (targetSessionId) {
            useLiveStreamStore.getState().ingestEvent(targetSessionId, liveEvent, targetEmployeeId);
          }
        }
        return;
      }

      if (event.type === 'llm_start') {
        llmChunkBufferRef.current = '';
        llmChunkSessionRef.current = activeVoiceSessionId;
        if (activeVoiceSessionId) {
          clearAwaitingUserMessage(activeVoiceSessionId);
          markSessionActive(activeVoiceSessionId, {
            employeeId,
            agentName: resolvedAgentName,
            lastActivity: Date.now(),
            isStreaming: true,
            prewarm: false,
          });
        }
      }
      if (event.type === 'llm_end') {
        llmChunkBufferRef.current = '';
        if (activeVoiceSessionId) {
          markSessionActive(activeVoiceSessionId, {
            employeeId,
            agentName: resolvedAgentName,
            lastActivity: Date.now(),
            isStreaming: false,
            prewarm: false,
          });
        }
      }
      if (event.type === 'llm_chunk') {
        if (!event.text || !activeVoiceSessionId) {
          return;
        }
        clearAwaitingUserMessage(activeVoiceSessionId);
        if (eventSessionId && llmChunkSessionRef.current !== eventSessionId) {
          llmChunkBufferRef.current = '';
          llmChunkSessionRef.current = eventSessionId;
        }
        const dialogKind = event.spoken ? 'spoken' : 'assistant';
        const nextText = event.spoken ? event.text : `${llmChunkBufferRef.current}${event.text}`;
        llmChunkBufferRef.current = nextText;
        queueVoiceDialogUpdate(
          activeVoiceSessionId,
          nextText.trim(),
          dialogKind,
          event.timestamp ?? Date.now()
        );
        if (event.spoken) {
          appendSpokenAssistantToTimeline(activeVoiceSessionId, nextText.trim(), {
            timestamp: event.timestamp ?? Date.now(),
            source: 'llm_chunk',
          });
        }
      }
      if (event.type === 'interrupt') {
        bargeInUntilRef.current = Date.now() + 2000;
        if (partialCommitTimerRef.current !== null) {
          window.clearTimeout(partialCommitTimerRef.current);
          partialCommitTimerRef.current = null;
        }
        earlyCommitRef.current = null;
        stopTTSPlayback();
      }

      if (event.type === 'transcription' && event.text && activeVoiceSessionId) {
        if ((event as { fromWakeWord?: boolean }).fromWakeWord === true) {
          clearAwaitingUserMessage(activeVoiceSessionId);
          markSessionActive(activeVoiceSessionId, {
            employeeId,
            agentName: resolvedAgentName,
            lastActivity: Date.now(),
            isStreaming: true,
            prewarm: false,
          });
        }
        if ((event as { intentResolved?: boolean }).intentResolved === true) {
          intentResolvedTranscriptionRef.current = event.text;
        }
      }

      if (event.type === 'session_stop_command') {
        void abortStreaming();
      }

      if (event.type === 'voice_approval_result') {
        const eventSessionId =
          typeof (event as { sessionId?: unknown }).sessionId === 'string' &&
          (event as { sessionId?: string }).sessionId!.trim().length > 0
            ? (event as { sessionId?: string }).sessionId!.trim()
            : null;
        const approvalSessionId =
          eventSessionId ?? activeVoiceSessionId ?? sessionIdForStreams ?? null;
        if (event.spokenResponse) {
          queueVoiceDialogUpdate(approvalSessionId, event.spokenResponse, 'spoken', Date.now());
          appendSpokenAssistantToTimeline(approvalSessionId, event.spokenResponse, {
            source: 'voice_approval_result',
          });
        }
        const approvalTranscript = event.originalTranscription?.trim();
        if (approvalTranscript) {
          setLastUserMessage(approvalTranscript);
          if (approvalSessionId) {
            storeSetLastUserMessage(approvalSessionId, approvalTranscript);
          }
          appendQueuedMessageLocally(approvalTranscript, approvalSessionId);
        }
        if (approvalSessionId) {
          setApprovalLoading(approvalSessionId, false, false);
        }
        if (event.success === false) {
          showError(event.errorMessage || t('chat.dialogErrors.unableApproveTool'));
          return;
        }
        const toolExecutionIdFromEvent = (event as { toolExecutionId?: unknown }).toolExecutionId;
        const resolvedToolExecutionId =
          typeof toolExecutionIdFromEvent === 'string' && toolExecutionIdFromEvent.trim().length > 0
            ? toolExecutionIdFromEvent.trim()
            : (effectivePendingApproval?.id ?? null);
        acknowledgeApprovalResolution(resolvedToolExecutionId, {
          sessionId: approvalSessionId,
        });
        if (approvalSessionId) {
          setPendingApproval(approvalSessionId, null);
        }
        if (activeVoiceSessionId) {
          markSessionActive(activeVoiceSessionId, {
            employeeId,
            agentName: resolvedAgentName,
            lastActivity: Date.now(),
            hasPendingApproval: false,
          });
        }
      }

      const voiceEventType = (event as { type?: string }).type;
      if (
        voiceEventType === 'tool_start' ||
        voiceEventType === 'tool_started' ||
        voiceEventType === 'tool_complete' ||
        voiceEventType === 'tool_error'
      ) {
        const toolEvent = event as {
          type: 'tool_start' | 'tool_started' | 'tool_complete' | 'tool_error';
          timestamp?: number;
          data?: Record<string, unknown>;
          sessionId?: string;
        };
        const approvalSignal = resolveToolApprovalSignal(toolEvent);
        if (!approvalSignal) {
          return;
        }
        const toolData = approvalSignal.toolData;
        const toolMeta = approvalSignal.metadata;
        const toolDataRecord = toolData as Record<string, unknown>;
        const toolExecutionId = approvalSignal.toolExecutionId;
        const toolEventSessionId =
          typeof toolEvent.sessionId === 'string' && toolEvent.sessionId.trim().length > 0
            ? toolEvent.sessionId.trim()
            : typeof toolDataRecord.sessionId === 'string' &&
                toolDataRecord.sessionId.trim().length > 0
              ? toolDataRecord.sessionId.trim()
              : typeof toolMeta.sessionId === 'string' && toolMeta.sessionId.trim().length > 0
                ? toolMeta.sessionId.trim()
                : null;
        const approvalSessionId =
          toolEventSessionId ?? activeVoiceSessionId ?? sessionIdForStreams ?? null;

        if (
          (toolEvent.type === 'tool_start' || toolEvent.type === 'tool_started') &&
          toolExecutionId &&
          approvalSignal.isPendingApproval
        ) {
          if (approvalSessionId) {
            const pendingApproval = buildPendingApprovalFromToolStart({
              executionId: toolExecutionId,
              toolData: {
                ...(toolData ?? {}),
                metadata: toolMeta,
              },
              eventTimestamp: new Date(toolEvent.timestamp ?? Date.now()),
              employeeId,
              sessionId: approvalSessionId,
            });
            setPendingToolApproval(prev =>
              prev && prev.id === pendingApproval.id && prev.status === pendingApproval.status
                ? prev
                : pendingApproval
            );
            setPendingApproval(approvalSessionId, pendingApproval);
            setApprovalLoading(approvalSessionId, false, false);

            const approvalRequest = resolvePendingApprovalRequest(pendingApproval);
            const approvalReason = approvalRequest ?? resolvePendingToolReason(pendingApproval);
            if (approvalReason) {
              const existingContext = useSessionConversationStore
                .getState()
                .getConversation(
                  approvalSessionId,
                  effectiveRemoteDeviceId
                    ? { deviceId: effectiveRemoteDeviceId, employeeId }
                    : undefined
                )?.sessionContext;
              const lastUpdatedAt = toTimestamp(existingContext?.lastDialogUpdatedAt) ?? 0;
              const MIN_SPOKEN_DIALOG_VISIBLE_MS = 1200;
              const recentlySpoken =
                existingContext?.lastDialogKind === 'spoken' &&
                lastUpdatedAt > 0 &&
                Date.now() - lastUpdatedAt < MIN_SPOKEN_DIALOG_VISIBLE_MS;
              if (!(approvalRequest && recentlySpoken)) {
                queueVoiceDialogUpdate(
                  approvalSessionId,
                  approvalReason,
                  approvalRequest ? 'spoken' : 'tool',
                  Date.now()
                );
              }
            }
            markSessionActive(approvalSessionId, {
              employeeId,
              agentName: resolvedAgentName,
              lastActivity: Date.now(),
              hasPendingApproval: true,
            });
          }
        }

        if (
          (toolEvent.type === 'tool_complete' || toolEvent.type === 'tool_error') &&
          toolExecutionId &&
          effectivePendingApproval?.id === toolExecutionId
        ) {
          acknowledgeApprovalResolution(toolExecutionId, { sessionId: approvalSessionId });
          if (approvalSessionId) {
            setPendingApproval(approvalSessionId, null);
            markSessionActive(approvalSessionId, {
              employeeId,
              agentName: resolvedAgentName,
              lastActivity: Date.now(),
              hasPendingApproval: false,
            });
          }
        }
      }

      if (event.type === 'queued_message') {
        if (event.text) {
          setLastUserMessage(event.text);
          const queuedSessionId =
            eventSessionId ??
            activeVoiceSessionId ??
            sessionIdForStreams ??
            currentSession?.id ??
            sessionId ??
            null;
          if (queuedSessionId) {
            storeSetLastUserMessage(queuedSessionId, event.text);
          } else if (voiceStoreSessionId) {
            storeSetLastUserMessage(voiceStoreSessionId, event.text);
          }
          appendQueuedMessageLocally(event.text, queuedSessionId);
        }
      }

      if (event.type === 'session_created') {
        let createdSessionId = '';
        if (typeof event.sessionId === 'string') {
          createdSessionId = event.sessionId;
        } else if (
          typeof (event as { data?: { sessionId?: string } }).data?.sessionId === 'string'
        ) {
          createdSessionId = (event as { data?: { sessionId?: string } }).data?.sessionId ?? '';
        }
        const trimmed = createdSessionId.trim();
        if (trimmed) {
          const now = Date.now();
          const last = lastVoiceSessionCreatedRef.current;
          if (last && last.id === trimmed && now - last.ts < 2000) {
            return;
          }
          lastVoiceSessionCreatedRef.current = { id: trimmed, ts: now };
          const normalizedCurrentId = normalizeChatSessionId(
            sessionIdForStreams ?? currentSession?.id ?? sessionId ?? initialSession?.id ?? null
          );
          const isNewSession = !normalizedCurrentId || normalizedCurrentId !== trimmed;
          if (isNewSession) {
            syncSessionId(trimmed);
            useSessionConversationStore.getState().clearConversation(trimmed);
          }
          const isPrewarmed = (event as { prewarmed?: boolean }).prewarmed === true;
          const eventEmployeeId = (event as { employeeId?: string }).employeeId ?? employeeId;
          markSessionActive(trimmed, {
            employeeId: eventEmployeeId,
            agentName: resolvedAgentName || eventEmployeeId,
            lastActivity: Date.now(),
            isStreaming: false,
            prewarm: isPrewarmed,
          });
        }
      }

      if (event.type === 'speak_text') {
        if (event.text && isVoiceModeRef.current) {
          if (activeVoiceSessionId) {
            clearAwaitingUserMessage(activeVoiceSessionId);
            markSessionActive(activeVoiceSessionId, {
              employeeId,
              agentName: resolvedAgentName,
              lastActivity: Date.now(),
              isStreaming: true,
              prewarm: false,
            });
          }
          queueVoiceDialogUpdate(
            activeVoiceSessionId,
            event.text,
            'spoken',
            event.timestamp ?? Date.now()
          );
          appendSpokenAssistantToTimeline(activeVoiceSessionId, event.text, {
            timestamp: event.timestamp ?? Date.now(),
            source: 'speak_text',
          });
        }
      }

      if (event.type === 'wake_word_listening') {
        setIsWakeWordListening(event.active === true);
      }

      if (event.type === 'wake_word_detected') {
        setIsWakeWordListening(false);
        stopTTSPlayback();
      }

      if (event.type === 'reasoning_text') {
        if (activeVoiceSessionId && event.text) {
          clearAwaitingUserMessage(activeVoiceSessionId);
          const store = useSessionConversationStore.getState();
          const conversation = store.getConversation(
            activeVoiceSessionId,
            effectiveRemoteDeviceId ? { deviceId: effectiveRemoteDeviceId, employeeId } : undefined
          );
          const sessionContext = conversation?.sessionContext;
          if (!event.spoken && sessionContext?.lastDialogKind === 'spoken') {
            const rawUpdatedAt = sessionContext.lastDialogUpdatedAt;
            const lastUpdatedAt = toTimestamp(rawUpdatedAt) ?? 0;
            if (lastUpdatedAt && Date.now() - lastUpdatedAt < 5000) {
              return;
            }
          }
          const dialogKind = event.spoken ? 'spoken' : 'reasoning';
          const previous =
            sessionContext?.lastDialogKind === 'reasoning'
              ? (sessionContext.lastDialogContent ?? '')
              : '';
          const combined = previous ? `${previous}${event.text}` : event.text;
          const truncated = combined.length > 500 ? combined.slice(-500) : combined;
          queueVoiceDialogUpdate(
            activeVoiceSessionId,
            truncated.trim(),
            dialogKind,
            event.timestamp ?? Date.now()
          );
        }
      }
    },
    onBargeIn: () => {
      stopTTSPlayback();
    },
  });

  lastSpeakingDurationMsRef.current = lastSpeakingDurationMs;
  const showTransientLastUserMessage = useCallback(
    (
      text: string,
      options?: {
        durationMs?: number;
        persistToStore?: boolean;
      }
    ) => {
      const trimmedText = text.trim();
      if (!trimmedText) {
        return;
      }
      if (lastUserMessageTimerRef.current) {
        clearTimeout(lastUserMessageTimerRef.current);
      }
      setLastUserMessage(trimmedText);
      if (options?.persistToStore && voiceStoreSessionId) {
        useVoiceSessionStore.getState().setLastUserMessage(voiceStoreSessionId, trimmedText);
      }
      lastUserMessageTimerRef.current = setTimeout(() => {
        setLastUserMessage(null);
      }, options?.durationMs ?? 5000);
    },
    [setLastUserMessage, voiceStoreSessionId]
  );

  const { sendUserText } = useConversationPipeline({
    serverLoopEnabled: voiceServerLoopEnabled,
    ensureSessionForVoice,
    sendTextMessageViaWs,
  });

  const effectiveTTSPlaying = isTTSPlaying || isWebSocketTTSPlaying;
  const shouldShowTransientVoiceUserMessage = isVoiceMode && !windowed;
  const isApprovalListening = effectivePendingApproval?.status === 'pending';
  const {
    setRecordingState: setVoiceRecordingState,
    setMicAudioLevel,
    setTTSPlaying,
    setTTSAudioLevel,
    updateAudioStartTime,
    setVoiceTranscription: storeSetVoiceTranscription,
    setLastUserMessage: storeSetLastUserMessage,
    setSpeakerSegments,
    setVoiceError,
    setWakeWordListening,
    setLoading: setVoiceLoading,
    setStreamingOutput: setVoiceStoreStreamingOutput,
    setTextTimelineStreaming,
    setTextTimelineHistoryState,
    setPendingApproval,
    clearSession: clearVoiceSession,
    setUIConfig,
    triggerGreeting: triggerVoiceGreeting,
    setVoiceMode: setVoiceStoreMode,
    clearWakeWordMessage,
    setLastSummonKey,
    setSessionMetadata,
    setApprovalLoading,
    clearVoiceCommand,
    setDictating,
    clearDictationCommand,
  } = useVoiceSessionStore.getState();

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    const mappedState =
      recordingState === 'error'
        ? 'idle'
        : (recordingState as 'idle' | 'connecting' | 'recording' | 'processing');
    setVoiceRecordingState(voiceStoreSessionId, mappedState);
  }, [voiceStoreSessionId, recordingState, setVoiceRecordingState]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setMicAudioLevel(voiceStoreSessionId, micAudioLevel);
  }, [voiceStoreSessionId, micAudioLevel, setMicAudioLevel]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setTTSPlaying(voiceStoreSessionId, effectiveTTSPlaying);
  }, [voiceStoreSessionId, effectiveTTSPlaying, setTTSPlaying]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setTTSAudioLevel(voiceStoreSessionId, outputAudioLevel ?? ttsAudioLevel);
  }, [voiceStoreSessionId, outputAudioLevel, ttsAudioLevel, setTTSAudioLevel]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    storeSetVoiceTranscription(voiceStoreSessionId, voiceTranscription);
  }, [voiceStoreSessionId, voiceTranscription, storeSetVoiceTranscription]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    storeSetLastUserMessage(voiceStoreSessionId, lastUserMessage);
  }, [voiceStoreSessionId, lastUserMessage, storeSetLastUserMessage]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setSpeakerSegments(voiceStoreSessionId, speakerSegments);
  }, [voiceStoreSessionId, speakerSegments, setSpeakerSegments]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setVoiceError(voiceStoreSessionId, voiceError);
  }, [voiceStoreSessionId, voiceError, setVoiceError]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setWakeWordListening(voiceStoreSessionId, isWakeWordListening);
  }, [voiceStoreSessionId, isWakeWordListening, setWakeWordListening]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setVoiceLoading(voiceStoreSessionId, shouldVoiceShowLoading);
  }, [voiceStoreSessionId, shouldVoiceShowLoading, setVoiceLoading]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setVoiceStoreStreamingOutput(voiceStoreSessionId, streamingOutput || null);
  }, [voiceStoreSessionId, streamingOutput, setVoiceStoreStreamingOutput]);

  useEffect(() => {
    const approvalSessionId =
      effectivePendingApproval?.sessionId ?? voiceStoreSessionId ?? sessionIdForStreams ?? null;
    if (!approvalSessionId) return;
    const storeApproval =
      useVoiceSessionStore.getState().sessions[approvalSessionId]?.pendingApproval ?? null;
    if (!effectivePendingApproval && !storeApproval) {
      return;
    }
    if (
      effectivePendingApproval &&
      storeApproval &&
      effectivePendingApproval.id === storeApproval.id &&
      effectivePendingApproval.status === storeApproval.status &&
      effectivePendingApproval.type === storeApproval.type
    ) {
      return;
    }
    setPendingApproval(approvalSessionId, effectivePendingApproval ?? null);
  }, [
    effectivePendingApproval?.sessionId,
    sessionIdForStreams,
    setPendingApproval,
    effectivePendingApproval,
    voiceStoreSessionId,
  ]);

  const cleanupSessionIdRef = useRef(sessionIdForStreams);
  const stopTTSPlaybackRef = useRef(stopTTSPlayback);
  const isVoiceModeRef = useRef(isVoiceMode);
  const consumedSummonKeysRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    cleanupSessionIdRef.current = voiceStoreSessionId;
  }, [voiceStoreSessionId]);
  useEffect(() => {
    stopTTSPlaybackRef.current = stopTTSPlayback;
  }, [stopTTSPlayback]);
  useEffect(() => {
    isVoiceModeRef.current = isVoiceMode;
  }, [isVoiceMode]);
  useEffect(() => {
    return () => {
      const currentMode = isVoiceModeRef.current ? 'voice' : 'text';
      setPreferredUIMode(currentMode).catch(() => {});
      stopTTSPlaybackRef.current();
      const id = cleanupSessionIdRef.current;
      if (id) {
        clearVoiceSession(id);
      }
    };
  }, [clearVoiceSession, setPreferredUIMode]);

  useEffect(() => {
    if (!sessionIdForStreams || !playTTSAudioFromUrl) return;
    registerTTSPlayer(sessionIdForStreams, playTTSAudioFromUrl);
    return () => {
      unregisterTTSPlayer(sessionIdForStreams);
    };
  }, [sessionIdForStreams, playTTSAudioFromUrl]);

  // A reconnect can briefly replace every live session source with an empty placeholder. Keep the
  // last conversation-bearing snapshot for the same session so an existing chat never flashes the
  // new-chat suggestions while its durable transcript is being rebound.
  const lastStableTimelineSessionRef = useRef<SessionConversation | null>(null);
  const sessionForTimeline = useMemo(() => {
    const isPlaceholderSession = (conversation: SessionConversation | null | undefined) =>
      (conversation?.sessionContext as { __aglitPlaceholderSnapshot?: boolean } | undefined)
        ?.__aglitPlaceholderSnapshot === true;
    const targetSessionId =
      normalizeChatSessionId(sessionId) ??
      normalizeChatSessionId(initialSession?.id) ??
      normalizeChatSessionId(conversationFromStore?.id) ??
      null;
    const matchesTargetSession = (
      conversation: SessionConversation | null | undefined
    ): SessionConversation | null => {
      if (!conversation) {
        return null;
      }
      if (!targetSessionId) {
        return conversation;
      }
      return normalizeChatSessionId(conversation.id) === targetSessionId ? conversation : null;
    };
    const chooseBetterSession = (
      candidate: SessionConversation | null | undefined,
      best: SessionConversation | null,
      bestScore: {
        latestMessageMs: number;
        messageCount: number;
        toolCount: number;
      }
    ): {
      session: SessionConversation | null;
      score: {
        latestMessageMs: number;
        messageCount: number;
        toolCount: number;
      };
    } => {
      if (!candidate) {
        return { session: best, score: bestScore };
      }
      const latestMessageMs = (candidate.messages ?? []).reduce((latest, message) => {
        const timestamp = new Date(message.timestamp).getTime();
        return Number.isFinite(timestamp) ? Math.max(latest, timestamp) : latest;
      }, 0);
      const candidateScore = {
        latestMessageMs,
        messageCount: candidate.messages?.length ?? 0,
        toolCount: candidate.toolExecutions?.length ?? 0,
      };
      // The timeline is a conversation surface. A stale tool-heavy snapshot must never outrank a
      // freshly hydrated transcript merely because it contains more rows. The newest message wins;
      // counts only break ties between snapshots of the same causal tail.
      if (
        candidateScore.latestMessageMs > bestScore.latestMessageMs ||
        (candidateScore.latestMessageMs === bestScore.latestMessageMs &&
          (candidateScore.messageCount > bestScore.messageCount ||
            (candidateScore.messageCount === bestScore.messageCount &&
              candidateScore.toolCount > bestScore.toolCount)))
      ) {
        return { session: candidate, score: candidateScore };
      }
      if (
        candidateScore.latestMessageMs === bestScore.latestMessageMs &&
        candidateScore.messageCount === bestScore.messageCount &&
        candidateScore.toolCount === bestScore.toolCount &&
        best &&
        isPlaceholderSession(best) &&
        !isPlaceholderSession(candidate)
      ) {
        return { session: candidate, score: candidateScore };
      }
      return { session: best, score: bestScore };
    };
    const matchingCurrentSession = matchesTargetSession(currentSession);
    const matchingConversationFromStore = matchesTargetSession(conversationFromStore);
    const matchingInitialSession = matchesTargetSession(initialSession);
    const currentMsgCount = matchingCurrentSession?.messages?.length ?? 0;
    const currentToolCount = matchingCurrentSession?.toolExecutions?.length ?? 0;

    let bestSession =
      matchingCurrentSession ?? matchingConversationFromStore ?? matchingInitialSession ?? null;
    let bestScore =
      bestSession === matchingCurrentSession
        ? {
            latestMessageMs: (matchingCurrentSession?.messages ?? []).reduce((latest, message) => {
              const timestamp = new Date(message.timestamp).getTime();
              return Number.isFinite(timestamp) ? Math.max(latest, timestamp) : latest;
            }, 0),
            messageCount: currentMsgCount,
            toolCount: currentToolCount,
          }
        : {
            latestMessageMs: (bestSession?.messages ?? []).reduce((latest, message) => {
              const timestamp = new Date(message.timestamp).getTime();
              return Number.isFinite(timestamp) ? Math.max(latest, timestamp) : latest;
            }, 0),
            messageCount: bestSession?.messages?.length ?? 0,
            toolCount: bestSession?.toolExecutions?.length ?? 0,
          };

    ({ session: bestSession, score: bestScore } = chooseBetterSession(
      matchingConversationFromStore,
      bestSession,
      bestScore
    ));
    ({ session: bestSession } = chooseBetterSession(
      matchingInitialSession,
      bestSession,
      bestScore
    ));

    let sessionWithFallback =
      bestSession ??
      createPlaceholderSession({
        employeeId,
        agentName: resolvedAgentName,
      });
    const hasTimelineActivity = (conversation: SessionConversation): boolean =>
      (conversation.messages?.length ?? 0) > 0 ||
      (conversation.toolExecutions?.length ?? 0) > 0 ||
      Boolean(conversation.pausedAction) ||
      Boolean(
        conversation.liveStreamSnapshots && Object.keys(conversation.liveStreamSnapshots).length > 0
      ) ||
      Boolean(conversation.sessionContext?.lastDialogContent?.trim());
    const stableTimelineSession = lastStableTimelineSessionRef.current;
    if (
      !hasTimelineActivity(sessionWithFallback) &&
      stableTimelineSession &&
      normalizeChatSessionId(stableTimelineSession.id) ===
        normalizeChatSessionId(sessionWithFallback.id)
    ) {
      sessionWithFallback = stableTimelineSession;
    }
    const now = Date.now();
    const existingMessages = sessionWithFallback.messages ?? [];
    const hasVisibleUserMessage = existingMessages.some(
      message => message.role === 'user' && message.hidden !== true
    );
    const matchingOptimisticMessages = localOptimisticTextMessages.filter(entry => {
      if (entry.sessionId === sessionWithFallback.id) {
        return true;
      }
      if (entry.message.clientMessageId?.startsWith('native-input:')) return false;
      if (hasVisibleUserMessage) {
        return false;
      }
      const timestamp = new Date(entry.message.timestamp).getTime();
      return Number.isFinite(timestamp) && now - timestamp < 30_000;
    });
    if (matchingOptimisticMessages.length === 0) {
      return sessionWithFallback;
    }
    const messagesToAppend = matchingOptimisticMessages
      .map(entry => entry.message)
      .filter(message => {
        const normalizedContent = normalizeLocalUserMessageContent(message.content);
        return !existingMessages.some(existing => {
          if (message.clientMessageId && (existing.clientMessageId === message.clientMessageId ||
              existing.metadata?.messageId === message.clientMessageId)) {
            return true;
          }
          // Native answers have a stable request identity. An older "yes" must
          // not hide a new reply, and grouped answers may gain question headers.
          if (message.clientMessageId?.startsWith('native-input:')) return false;
          const existingContent = normalizeLocalUserMessageContent(existing.content);
          return (
            existing.role === message.role &&
            existingContent.length > 0 &&
            existingContent === normalizedContent
          );
        });
      });
    if (messagesToAppend.length === 0) {
      return sessionWithFallback;
    }
    return {
      ...sessionWithFallback,
      messages: [...existingMessages, ...messagesToAppend],
      lastActivity: new Date(),
    };
  }, [
    employeeId,
    conversationFromStore?.id,
    conversationFromStore?.liveStreamSnapshots,
    conversationFromStore?.messages,
    conversationFromStore?.pausedAction,
    conversationFromStore?.sessionContext,
    conversationFromStore?.startTime,
    conversationFromStore?.title,
    conversationFromStore?.toolExecutions,
    currentSession?.id,
    currentSession?.liveStreamSnapshots,
    currentSession?.messages,
    currentSession?.pausedAction,
    currentSession?.sessionContext,
    currentSession?.startTime,
    currentSession?.title,
    currentSession?.toolExecutions,
    initialSession?.id,
    initialSession?.liveStreamSnapshots,
    initialSession?.messages,
    initialSession?.pausedAction,
    initialSession?.sessionContext,
    initialSession?.startTime,
    initialSession?.title,
    initialSession?.toolExecutions,
    localOptimisticTextMessages,
    normalizeLocalUserMessageContent,
    normalizeChatSessionId,
    resolvedAgentName,
    sessionId,
  ]);
  useEffect(() => {
    const hasTimelineActivity =
      (sessionForTimeline.messages?.length ?? 0) > 0 ||
      (sessionForTimeline.toolExecutions?.length ?? 0) > 0 ||
      Boolean(sessionForTimeline.pausedAction) ||
      Boolean(
        sessionForTimeline.liveStreamSnapshots &&
        Object.keys(sessionForTimeline.liveStreamSnapshots).length > 0
      ) ||
      Boolean(sessionForTimeline.sessionContext?.lastDialogContent?.trim());
    if (hasTimelineActivity) {
      lastStableTimelineSessionRef.current = sessionForTimeline;
      return;
    }
    if (
      lastStableTimelineSessionRef.current &&
      normalizeChatSessionId(lastStableTimelineSessionRef.current.id) !==
        normalizeChatSessionId(sessionForTimeline.id)
    ) {
      lastStableTimelineSessionRef.current = null;
    }
  }, [normalizeChatSessionId, sessionForTimeline]);
  useEffect(() => {
    if (localOptimisticTextMessages.length === 0) {
      return;
    }
    const confirmedUserMessagesBySession = new Map<string, Set<string>>();
    for (const sessionCandidate of [conversationFromStore, currentSession, initialSession]) {
      if (!sessionCandidate?.id) {
        continue;
      }
      const confirmedMessages =
        confirmedUserMessagesBySession.get(sessionCandidate.id) ?? new Set<string>();
      for (const message of sessionCandidate.messages ?? []) {
        if (message.role !== 'user' || message.hidden === true) {
          continue;
        }
        const normalizedContent = normalizeLocalUserMessageContent(message.content);
        if (normalizedContent) {
          confirmedMessages.add(normalizedContent);
        }
        if (typeof message.metadata?.messageId === 'string') {
          confirmedMessages.add(message.metadata.messageId);
        }
      }
      confirmedUserMessagesBySession.set(sessionCandidate.id, confirmedMessages);
    }
    if (confirmedUserMessagesBySession.size === 0) {
      return;
    }
    setLocalOptimisticTextMessages(previous => {
      const retained = previous.filter(entry => {
        const confirmedMessages = confirmedUserMessagesBySession.get(entry.sessionId);
        if (!confirmedMessages) {
          return true;
        }
        const identity = entry.message.clientMessageId;
        return !confirmedMessages.has(identity?.startsWith('native-input:')
          ? identity : normalizeLocalUserMessageContent(entry.message.content));
      });
      if (retained.length === previous.length) {
        return previous;
      }
      const retainedIds = new Set(
        retained.map(entry => entry.message.clientMessageId).filter(Boolean)
      );
      for (const entry of previous) {
        const clientMessageId = entry.message.clientMessageId;
        if (!clientMessageId || retainedIds.has(clientMessageId)) {
          continue;
        }
        const timer = localOptimisticTextMessageTimersRef.current[clientMessageId];
        if (timer) {
          clearTimeout(timer);
          delete localOptimisticTextMessageTimersRef.current[clientMessageId];
        }
      }
      return retained;
    });
  }, [
    conversationFromStore,
    currentSession,
    initialSession,
    localOptimisticTextMessages.length,
    normalizeLocalUserMessageContent,
  ]);
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      (!(window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__ &&
        !(window as Window & { ReactNativeWebView?: unknown }).ReactNativeWebView)
    ) {
      return;
    }
    console.log('[mobile-chat-debug] ChatDialog timeline session', {
      sessionId: sessionForTimeline.id,
      propSessionId: sessionId,
      currentSessionId: currentSession?.id ?? null,
      storeSessionId: conversationFromStore?.id ?? null,
      initialSessionId: initialSession?.id ?? null,
      messageCount: sessionForTimeline.messages?.length ?? 0,
      toolExecutionCount: sessionForTimeline.toolExecutions?.length ?? 0,
      isPlaceholder:
        (sessionForTimeline.sessionContext as { __aglitPlaceholderSnapshot?: boolean } | undefined)
          ?.__aglitPlaceholderSnapshot === true,
    });
  }, [
    conversationFromStore?.id,
    conversationFromStore?.messages?.length,
    conversationFromStore?.toolExecutions?.length,
    currentSession?.id,
    currentSession?.messages?.length,
    currentSession?.toolExecutions?.length,
    initialSession?.id,
    initialSession?.messages?.length,
    initialSession?.toolExecutions?.length,
    sessionForTimeline.id,
    sessionForTimeline.messages?.length,
    sessionForTimeline.sessionContext,
    sessionForTimeline.toolExecutions?.length,
    sessionId,
  ]);

  useOAuthVoiceTimeline({
    enabled: isVoiceMode,
    ready: isWebSocketConnected,
    scope: `${employeeId}:${sessionIdForStreams ?? ''}`,
    messages: sessionForTimeline.messages ?? [],
    tools: sessionForTimeline.toolExecutions ?? [],
    filler: null,
    approval:
      effectivePendingApproval?.status === 'pending'
        ? {
            id: effectivePendingApproval.id,
            text:
              resolvePendingApprovalRequest(effectivePendingApproval) ??
              resolvePendingToolReason(effectivePendingApproval) ??
              'Please review the pending action.',
          }
        : null,
    speak: speakOAuthText,
  });
  useEffect(() => {
    if (!isOpen || !props.autoLaunch || autoLaunchTriggeredRef.current) {
      return;
    }
    // Seed native reply history before dispatching the first recognized turn.
    // If audio fails, retain the accepted request as a text conversation.
    if (isVoiceMode && !isWebSocketConnected && recordingState !== 'error') return;
    const initial = initialMessageRef.current.trim();
    if (!initial) {
      return;
    }
    const launchEmployeeId =
      typeof employeeId === 'string' && employeeId.trim().length > 0 ? employeeId.trim() : null;
    if (!launchEmployeeId) {
      return;
    }
    autoLaunchTriggeredRef.current = true;
    setLocalSendPending(true);
    const launchPromise = sendAutoLaunchMessage(
      {
        message: initial,
        clientMessageId: props.initialClientMessageId ?? undefined,
        attachments:
          Array.isArray(props.initialAttachments) && props.initialAttachments.length > 0
            ? props.initialAttachments
            : undefined,
      },
      setMessage,
      handleStream
    );
    void launchPromise
      .then(() => props.onAutoLaunchComplete?.())
      .catch(error => {
        console.error('[ChatDialogController] Failed to resume pending new-chat launch', {
          sessionId: sessionIdRef.current ?? sessionId ?? null,
          clientMessageId: props.initialClientMessageId ?? null,
          error,
        });
      })
      .finally(() => setLocalSendPending(false));
  }, [
    employeeId,
    handleStream,
    initialMessageRef,
    isOpen,
    isVoiceMode,
    isWebSocketConnected,
    recordingState,
    props.autoLaunch,
    props.initialAttachments,
    props.initialClientMessageId,
    props.initialMessage,
    props.onAutoLaunchComplete,
    setMessage,
  ]);
  const hasAssistantMessageInTimeline = useMemo(
    () => hasAssistantThoughtAfterLastUser(sessionForTimeline.messages),
    [sessionForTimeline.messages]
  );
  const hasVisibleChatMessages = useMemo(
    () =>
      localOptimisticTextMessages.length > 0 ||
      (sessionForTimeline.messages ?? []).some(message => message.hidden !== true),
    [localOptimisticTextMessages.length, sessionForTimeline.messages]
  );

  const timelineStreamingText =
    rawTimelineStreamingTextIsSyntheticFiller && hasAssistantMessageInTimeline
      ? ''
      : rawTimelineStreamingText;
  const timelineStreamingTextIsSyntheticFiller =
    rawTimelineStreamingTextIsSyntheticFiller && !hasAssistantMessageInTimeline;

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setTextTimelineStreaming(
      voiceStoreSessionId,
      timelineStreamingText || null,
      timelineStreamingTextIsSyntheticFiller
    );
  }, [
    voiceStoreSessionId,
    timelineStreamingText,
    timelineStreamingTextIsSyntheticFiller,
    setTextTimelineStreaming,
  ]);
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setTextTimelineHistoryState(voiceStoreSessionId, {
      hasOlderHistory,
      loadingOlderHistory,
    });
  }, [voiceStoreSessionId, hasOlderHistory, loadingOlderHistory, setTextTimelineHistoryState]);

  const voiceSessionId = voiceStoreSessionId;
  const approvalDialogSessionId = sessionIdForStreams ?? voiceSessionId ?? null;

  useEffect(() => {
    if (!voiceSessionId) return;
    setUIConfig(voiceSessionId, {
      voiceServerLoopEnabled,
      isCompact: useUniversalWindowedSizing,
    });
  }, [voiceSessionId, voiceServerLoopEnabled, useUniversalWindowedSizing, setUIConfig]);

  useEffect(() => {
    if (!voiceSessionId || greetingTrigger === 0) return;
    triggerVoiceGreeting(voiceSessionId);
  }, [voiceSessionId, greetingTrigger, triggerVoiceGreeting]);

  useEffect(() => {
    if (!voiceSessionId) return;
    setVoiceStoreMode(voiceSessionId, isVoiceMode);
  }, [isVoiceMode, voiceSessionId, setVoiceStoreMode]);

  const voiceSessionKey = approvalDialogSessionId ?? '';
  // Phrases seeded for this chat (for example by Ask Oncall) win over the agent's defaults.
  const seededExamplePhrases = useVoiceSessionStore(
    state => state.sessions[voiceStoreSessionId]?.textTimelineExamplePhrases ?? NO_SEEDED_EXAMPLE_PHRASES
  );
  const voiceCommand = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.voiceCommand ?? null
  );
  const dictationCommand = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.dictationCommand ?? null
  );
  const textTimelineLoadOlderHistoryRequestNonce = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.textTimelineLoadOlderHistoryRequestNonce ?? 0
  );
  const textTimelineAssistantDialogOpenRequestNonce = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.textTimelineAssistantDialogOpenRequestNonce ?? 0
  );
  const textTimelineExamplePhraseSelectRequestNonce = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.textTimelineExamplePhraseSelectRequestNonce ?? 0
  );
  const textTimelineExamplePhraseSelectValue = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.textTimelineExamplePhraseSelectValue ?? null
  );
  const lastHandledLoadOlderHistoryRequestRef = useRef(0);
  useEffect(() => {
    if (!voiceSessionId) {
      lastHandledLoadOlderHistoryRequestRef.current = 0;
      return;
    }
    if (textTimelineLoadOlderHistoryRequestNonce <= lastHandledLoadOlderHistoryRequestRef.current) {
      return;
    }
    lastHandledLoadOlderHistoryRequestRef.current = textTimelineLoadOlderHistoryRequestNonce;
    void loadOlderHistory();
  }, [voiceSessionId, textTimelineLoadOlderHistoryRequestNonce, loadOlderHistory]);
  const lastHandledAssistantDialogOpenRequestRef = useRef(0);
  useEffect(() => {
    if (!voiceSessionId) {
      lastHandledAssistantDialogOpenRequestRef.current = 0;
      return;
    }
    if (
      textTimelineAssistantDialogOpenRequestNonce <=
      lastHandledAssistantDialogOpenRequestRef.current
    ) {
      return;
    }
    lastHandledAssistantDialogOpenRequestRef.current = textTimelineAssistantDialogOpenRequestNonce;
    void reconnectSession();
  }, [voiceSessionId, textTimelineAssistantDialogOpenRequestNonce, reconnectSession]);
  const lastHandledExamplePhraseSelectRequestRef = useRef(0);
  const pendingVoiceDialogRef = useRef<{
    text: string;
    kind: SessionConversation['sessionContext']['lastDialogKind'];
    updatedAt: number;
  } | null>(null);
  const lastVoiceSessionCreatedRef = useRef<{ id: string; ts: number } | null>(null);
  const setLastDialogContent = useSessionConversationStore(state => state.setLastDialogContent);
  const clearAwaitingUserMessage = useCallback(
    (targetSessionId: string | null) => {
      if (!targetSessionId) {
        return;
      }
      const existingContext = useSessionConversationStore
        .getState()
        .getConversation(
          targetSessionId,
          effectiveRemoteDeviceId ? { deviceId: effectiveRemoteDeviceId, employeeId } : undefined
        )?.sessionContext;
      if (!existingContext?.awaitingUserMessage && !existingContext?.hiddenUntilUserMessage) {
        return;
      }
      updateLocalSessionContext(targetSessionId, {
        awaitingUserMessage: false,
        hiddenUntilUserMessage: false,
      });
    },
    [updateLocalSessionContext]
  );
  useEffect(() => {
    if (!voiceSessionId) {
      lastHandledExamplePhraseSelectRequestRef.current = 0;
      return;
    }
    if (
      textTimelineExamplePhraseSelectRequestNonce <=
      lastHandledExamplePhraseSelectRequestRef.current
    ) {
      return;
    }
    lastHandledExamplePhraseSelectRequestRef.current = textTimelineExamplePhraseSelectRequestNonce;
    if (
      typeof textTimelineExamplePhraseSelectValue !== 'string' ||
      textTimelineExamplePhraseSelectValue.trim().length === 0
    ) {
      return;
    }
    handleExamplePhraseClick(textTimelineExamplePhraseSelectValue);
  }, [
    voiceSessionId,
    textTimelineExamplePhraseSelectRequestNonce,
    textTimelineExamplePhraseSelectValue,
    handleExamplePhraseClick,
  ]);

  const queueVoiceDialogUpdate = useCallback(
    (
      targetSessionId: string | null,
      text: string,
      kind: SessionConversation['sessionContext']['lastDialogKind'],
      updatedAt?: number
    ) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return;
      }
      if (!targetSessionId) {
        pendingVoiceDialogRef.current = {
          text: trimmed,
          kind,
          updatedAt: updatedAt ?? Date.now(),
        };
        return;
      }
      updateLocalSessionContext(targetSessionId, {
        lastDialogContent: trimmed,
        lastDialogKind: kind,
        lastDialogUpdatedAt: updatedAt ?? Date.now(),
      });
      setLastDialogContent(targetSessionId, trimmed, {
        scope: effectiveRemoteDeviceId ? { deviceId: effectiveRemoteDeviceId, employeeId } : undefined,
        kind,
        updatedAt: updatedAt ?? Date.now(),
      });
    },
    [setLastDialogContent, updateLocalSessionContext, effectiveRemoteDeviceId, employeeId]
  );

  useEffect(() => {
    if (!sessionIdForStreams || !pendingVoiceDialogRef.current) {
      return;
    }
    const pending = pendingVoiceDialogRef.current;
    pendingVoiceDialogRef.current = null;
    queueVoiceDialogUpdate(sessionIdForStreams, pending.text, pending.kind, pending.updatedAt);
  }, [queueVoiceDialogUpdate, sessionIdForStreams]);

  const pendingWakeWordMessageDirect = useVoiceSessionStore(
    state => state.sessions[sessionIdForStreams ?? '']?.pendingWakeWordMessage ?? null
  );

  const layoutEmployeeId =
    typeof employeeId === 'string' && employeeId.trim().length > 0
      ? employeeId.trim()
      : typeof currentSession?.employeeId === 'string' && currentSession.employeeId.trim().length > 0
        ? currentSession.employeeId.trim()
        : employeeId;
  useEffect(() => {
    if (!onSessionIdChange) {
      return;
    }
    onSessionIdChange(currentSession?.id ?? sessionId ?? null);
  }, [currentSession?.id, onSessionIdChange, sessionId]);

  useEffect(() => {
    lastPartialRef.current = '';
    earlyCommitRef.current = null;
    lastTranscriptionRef.current = null;
    if (partialCommitTimerRef.current !== null) {
      window.clearTimeout(partialCommitTimerRef.current);
      partialCommitTimerRef.current = null;
    }
  }, [currentSession?.id, isVoiceMode]);

  const lastPersistedVoiceModeRef = useRef<{
    sessionId: string;
    voiceMode: boolean;
  } | null>(null);
  useEffect(() => {
    const targetSessionId =
      normalizeChatSessionId(currentSession?.id) ?? normalizeChatSessionId(sessionId) ?? null;
    if (!targetSessionId || !employeeId) {
      return;
    }

    // Hydration is authoritative state, not a user mutation. Baseline every newly mounted or
    // newly selected session without POSTing its existing value back to the runtime. Only a
    // subsequent voice-mode transition for the same session is persisted.
    if (lastPersistedVoiceModeRef.current?.sessionId !== targetSessionId) {
      lastPersistedVoiceModeRef.current = { sessionId: targetSessionId, voiceMode: isVoiceMode };
      return;
    }

    if (
      lastPersistedVoiceModeRef.current?.sessionId === targetSessionId &&
      lastPersistedVoiceModeRef.current?.voiceMode === isVoiceMode
    ) {
      return;
    }

    voiceModeOverrideRef.current = { value: isVoiceMode, timestamp: Date.now() };
    lastPersistedVoiceModeRef.current = { sessionId: targetSessionId, voiceMode: isVoiceMode };

    void runtimeAPI
      .updateVoiceMode(employeeId, targetSessionId, isVoiceMode)
      .catch((error: unknown) => {
        console.warn('⚠️ [ChatDialog] Error persisting voice mode:', error);
      });
  }, [isVoiceMode, employeeId, currentSession?.id, sessionId]);

  const prevVoiceModeSessionRef = useRef<string | null>(null);
  useEffect(() => {
    // A responsive/native remount must hydrate its saved mode before reporting a
    // default text value back to the route and cancelling the existing voice scene.
    if (voiceModePropChanged || (sessionId && (!currentSession?.id || prevVoiceModeSessionRef.current !== currentSession.id))) return;
    onModeChange?.(isVoiceMode ? 'voice' : 'text');
  }, [isVoiceMode, onModeChange, voiceModePropChanged, currentSession?.id, sessionId]);

  useEffect(() => {
    const activeSessionId = currentSession?.id ?? null;
    const previousSessionId = prevVoiceModeSessionRef.current;
    const override = voiceModeOverrideRef.current;

    if (activeSessionId === previousSessionId) {
      return;
    }

    if (!activeSessionId) {
      prevVoiceModeSessionRef.current = activeSessionId;
      return;
    }

    if (override && Date.now() - override.timestamp < 10_000) {
    } else {
      voiceModeOverrideRef.current = null;
      const sessionVoiceMode = currentSession?.sessionContext?.voiceMode;
      if (mode === 'voice') {
        setIsVoiceMode(true);
      // A saved chat preference is not this browser's microphone consent.
      } else if (sessionVoiceMode === true && isPrivateNativeRuntimeView()) {
        setIsVoiceMode(true);
      } else if (sessionVoiceMode === false) {
        setIsVoiceMode(false);
      }
    }

    prevVoiceModeSessionRef.current = activeSessionId;
  }, [currentSession?.id, currentSession?.sessionContext?.voiceMode, mode]);

  // A peer timeout/disconnect happens after startRecording resolves. Leave voice
  // mode on that failure too, so its controls never imply an active call.
  useEffect(() => {
    if (!isVoiceMode || recordingState !== 'error') return;
    showError(voiceError || 'Voice disconnected. Start Voice again to reconnect.');
    setIsVoiceMode(false);
  }, [isVoiceMode, recordingState, voiceError, showError, setIsVoiceMode]);

  useEffect(() => {
    if (!isMobileEmbeddedPublicChat || !isVoiceMode ||
        (voiceAvailable && sessionIdForStreams && employeeId)) return;
    // This only bounds the wait to find the chat and its model account. The
    // native bridge owns the separate microphone and connection deadlines.
    const timer = window.setTimeout(() => {
      showError('Couldn’t connect Voice to this chat. Wait for the computer to connect, then try Voice again.');
      setIsVoiceMode(false);
    }, 25_000);
    return () => window.clearTimeout(timer);
  }, [isMobileEmbeddedPublicChat, isVoiceMode, voiceAvailable, sessionIdForStreams, employeeId, showError, setIsVoiceMode]);

  const prevIsAvatarModeRef = useRef(false);
  useEffect(() => {
    // Capability discovery is asynchronous. Do not consume the mode transition
    // while the harness is still disabled; start once its account is ready.
    if (isVoiceMode && (!voiceAvailable || !sessionIdForStreams || !employeeId)) {
      return;
    }
    const wasAvatarMode = prevIsAvatarModeRef.current;
    prevIsAvatarModeRef.current = isVoiceMode;
    const isEnteringVoiceMode = !wasAvatarMode && isVoiceMode;
    const isLeavingVoiceMode = wasAvatarMode && !isVoiceMode;

    if (isEnteringVoiceMode) {
      // The explicit Voice action owns its pending session and room join.
      if (voiceModeTransitioningRef.current) return;
      if (mobileVoiceLaunch) {
        reportDevVoice('new-chat-launch-reused');
      }
      // Codex owns capture and playback on every surface. The retained
      // connectWebSocket compatibility method does not start a voice call.
      void startRecording().catch(error => {
        console.warn('[Voice] Start failed', error instanceof Error ? error.message : 'Unknown error');
        showError(
          error?.name === 'NotAllowedError'
            ? 'Microphone permission is required for Voice.'
            : error instanceof Error && error.message.trim()
              ? error.message
              : 'Unable to start voice. Please try again.'
        );
        setIsVoiceMode(false);
      });
    } else if (isLeavingVoiceMode) {
      disconnectWebSocket();
      void reconnectSession();
    }
  }, [
    isVoiceMode,
    voiceAvailable,
    mobileVoiceLaunch,
    recordingState,
    startRecording,
    windowed,
    isWebSocketConnected,
    disconnectWebSocket,
    reconnectSession,
    sessionIdForStreams,
    employeeId,
    setIsVoiceMode,
    showError,
  ]);

  const inlineMode = isPublicLayout || Boolean(props.inlineModeOverride) || windowed;

  const autoSpeakStartRef = useRef(false);
  const preferTerminalStreamOpen = Boolean(
    (isRemoteScopedWorkspaceTerminalSurface ||
      (isPublicLayout &&
        streamPreferences.terminal === true &&
        streamPreferences.desktop === false &&
        streamPreferences.browser === false)) &&
    !isRemoteScopedWorkspaceComputerSurface
  );
  const preferredTerminalSession = useMemo(
    () =>
      preferTerminalStreamOpen
        ? readPreferredRemoteChatTerminalSession(
            sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? null
          )
        : null,
    [preferTerminalStreamOpen, sessionForTimeline.id, sessionId, sessionIdForStreams]
  );
  const preferredTransitionDesktopStream = useMemo(
    () =>
      isPublicLayout && !preferTerminalStreamOpen
        ? readPreferredRemoteChatDesktopSnapshot(
            sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? null
          )
        : null,
    [
      isPublicLayout,
      preferTerminalStreamOpen,
      sessionForTimeline.id,
      sessionId,
      sessionIdForStreams,
    ]
  );

  const {
    activeStreamId,
    handleOpenLiveStream,
    handleCloseLiveStream,
    setActiveStreamId,
    publicPaneStream,
    activeStream,
    startingPublicDesktopStream,
    publicDesktopStreamError,
    terminalDialogOpen,
    setTerminalDialogOpen,
    handleOpenComputer,
    handleOpenTerminal,
  } = useLiveStreamUI({
    initialActiveStreamId,
    sessionId: sessionIdForStreams,
    employeeId: layoutEmployeeId,
    isOpen,
    liveStreams,
    orderedStreams,
    visualStreams,
    desktopStream,
    preferredTransitionDesktopStream,
    getStreamFromStore,
    isPublicLayout: enableInlineRemoteStreamLayout,
    enablePublicDesktopAutostart: enablePublicDesktopAutostart && !preferTerminalStreamOpen,
    selectPublicDesktopAutostart:
      (isDesktopSplitLayout ||
        isRemoteScopedWorkspaceComputerSurface ||
        props.initialRemoteSurface === 'computer' ||
        (isRemoteScopedWorkspaceChatSurface &&
          isExistingRouteChatSession &&
          !hasVisibleChatMessages)) &&
      !preferTerminalStreamOpen,
    preferTerminalOpen: preferTerminalStreamOpen,
    lockVisibleStreamSelection: Boolean(shouldShowApprovalDialog && effectivePendingApproval),
    windowed,
    allowSessionActions,
    ensureSessionForVoice,
    showInfo,
    forceHydrateLiveStreams,
  });
  const publicStreamExpansionSessionKey =
    sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? null;
  const [hasExplicitPublicStreamExpansion, setHasExplicitPublicStreamExpansion] = useState(true);
  const retainedLivePublicPaneStreamRef = useRef<LiveStream | null>(null);
  useEffect(() => {
    if (!publicStreamExpansionSessionKey) {
      return;
    }
    const eventName = `aglit-session-event-${publicStreamExpansionSessionKey}`;
    const handleTerminalPreviewCollapse = (event: Event) => {
      const detail = (event as CustomEvent<{ type?: string }>).detail;
      if (detail?.type !== 'live_stream_collapse') {
        return;
      }
      retainedLivePublicPaneStreamRef.current = null;
      setHasExplicitPublicStreamExpansion(false);
    };
    window.addEventListener(eventName, handleTerminalPreviewCollapse);
    return () => window.removeEventListener(eventName, handleTerminalPreviewCollapse);
  }, [publicStreamExpansionSessionKey]);
  useEffect(() => {
    const hasHandoffSnapshot = Boolean(
      readPreferredRemoteChatDesktopSnapshot(publicStreamExpansionSessionKey) ||
      readPreferredRemoteChatDesktopSnapshot(publicStreamOnlySessionId)
    );
    if (hasHandoffSnapshot || props.initialRemoteSurface === 'computer') {
      setHasExplicitPublicStreamExpansion(true);
    }
  }, [props.initialRemoteSurface, publicStreamExpansionSessionKey, publicStreamOnlySessionId]);
  const openLiveStreamWithTracking = useCallback(
    (targetSessionId: string, streamId: string, source: string) => {
      const explicitlySelectedStream = orderedStreams.find(
        stream =>
          stream.streamId === streamId &&
          (!stream.sessionId || stream.sessionId === targetSessionId)
      );
      if (openNativeMobileDesktop(explicitlySelectedStream)) return;
      if (canRenderInLiveStreamSurface(explicitlySelectedStream)) {
        retainedLivePublicPaneStreamRef.current = explicitlySelectedStream;
      }
      setHasExplicitPublicStreamExpansion(true);
      trackChatInteraction('chat_live_stream_opened', {
        source,
        stream_id: streamId,
      });
      handleOpenLiveStream(targetSessionId, streamId);
      // A dock thumbnail selects the outer stream stage without expanding its chat.
      onRequestStreamSelect?.();
    },
    [handleOpenLiveStream, onRequestStreamSelect, orderedStreams, trackChatInteraction]
  );
  const closeLiveStreamWithTracking = useCallback(() => {
    setHasExplicitPublicStreamExpansion(false);
    if (activeStreamId) {
      trackChatInteraction('chat_live_stream_closed', {
        stream_id: activeStreamId,
      });
    }
    handleCloseLiveStream();
  }, [activeStreamId, handleCloseLiveStream, trackChatInteraction]);

  const isDesktopStreamSelectedForPublicPane = Boolean(
    desktopStream?.streamId && publicPaneStream?.streamId === desktopStream.streamId
  );
  const isDesktopStreamVisibleInPublicPane = Boolean(
    isDesktopStreamSelectedForPublicPane && shouldUseDesktopSplitLayout
  );
  const isLiveDesktopStreamVisibleInPublicPane = Boolean(
    isDesktopStreamVisibleInPublicPane && desktopStream && isStreamRunning(desktopStream)
  );
  const isDesktopStreamActiveOrSelectedForPublicPane = Boolean(
    desktopStream?.streamId &&
    (isDesktopStreamSelectedForPublicPane ||
      activeStreamId === desktopStream.streamId ||
      activeStream?.streamId === desktopStream.streamId)
  );
  const isRunningDesktopStreamActiveOrSelectedForPublicPane = Boolean(
    isDesktopStreamActiveOrSelectedForPublicPane && desktopStream && isStreamRunning(desktopStream)
  );
  const handleOpenComputerWithSplitReveal = useCallback(
    async (options?: { auto?: boolean }) => {
      if (!options?.auto && openNativeMobileDesktop(desktopStream)) return;
      if (!options?.auto) {
        setHasExplicitPublicStreamExpansion(true);
      }
      if (!isPublicLayout) {
        await handleOpenComputer(options);
        return;
      }

      setTerminalDialogOpen(false);

      if (
        isSplitStreamPaneCollapsed &&
        (isRunningDesktopStreamActiveOrSelectedForPublicPane || startingPublicDesktopStream)
      ) {
        setIsSplitStreamPaneCollapsed(false);
        return;
      }

      if (isLiveDesktopStreamVisibleInPublicPane || startingPublicDesktopStream) {
        setIsSplitStreamPaneCollapsed(true);
        closeLiveStreamWithTracking();
        return;
      }

      setIsSplitStreamPaneCollapsed(false);

      const targetSessionId = resolveStreamSessionId(
        sessionIdForStreams,
        sessionForTimeline.id,
        sessionId
      );

      if (!targetSessionId) {
        await handleOpenComputer(options);
        return;
      }

      await handleOpenComputer(options);
    },
    [
      activeStream?.streamId,
      activeStreamId,
      closeLiveStreamWithTracking,
      desktopStream,
      handleOpenComputer,
      isLiveDesktopStreamVisibleInPublicPane,
      isPublicLayout,
      isRunningDesktopStreamActiveOrSelectedForPublicPane,
      isSplitStreamPaneCollapsed,
      resolveStreamSessionId,
      setIsSplitStreamPaneCollapsed,
      setTerminalDialogOpen,
      sessionForTimeline.id,
      sessionId,
      sessionIdForStreams,
      startingPublicDesktopStream,
    ]
  );
  const isPublicComputerButtonActive = isSplitLayoutEnabled
    ? isDesktopSplitLayout
      ? isLiveDesktopStreamVisibleInPublicPane || startingPublicDesktopStream
      : Boolean(startingPublicDesktopStream || (desktopStream && isStreamRunning(desktopStream)))
    : false;
  const isExpandedDesktopStreamActive = Boolean(
    activeStream &&
    activeStream.appId === 'desktop' &&
    activeStream.status === 'running' &&
    (!isSplitLayoutEnabled || !isSplitWideViewport)
  );
  const effectivePublicComputerButtonActive =
    isPublicComputerButtonActive || isExpandedDesktopStreamActive;
  const isTerminalVisibleInPublicPane = Boolean(
    preferTerminalStreamOpen &&
    (shouldUseDesktopSplitLayout ||
      (isRemoteScopedWorkspaceTerminalSurface && enableInlineRemoteStreamLayout))
  );
  const effectiveTerminalButtonActive = terminalDialogOpen || preferTerminalStreamOpen;
  const resolvedLivePublicPaneStream = canRenderInLiveStreamSurface(publicPaneStream)
    ? publicPaneStream
    : canRenderInLiveStreamSurface(preferredTransitionDesktopStream)
      ? preferredTransitionDesktopStream
      : null;
  const retainedLivePublicPaneStreamBeforeSelection = retainedLivePublicPaneStreamRef.current;
  // Route changes can clear public-pane selection before the replacement mini/fullscreen target
  // exists. Retain the live stream during that ownership-preserving render so its host, video,
  // peer, and input channel can move instead of unmounting.
  const livePublicPaneStream = resolvePersistentLiveStreamSelection({
    resolvedStream: avatarMonitorActive && desktopStream ? desktopStream : resolvedLivePublicPaneStream,
    retainedStream: retainedLivePublicPaneStreamBeforeSelection,
    availableStreams: orderedStreams,
    retainAcrossPresentationChange:
      isMiniChatDialog || preserveLiveStreamOnPresentationChange || isRemoteScopedViewer,
    fallbackSessionId: sessionIdForStreams,
  });
  retainedLivePublicPaneStreamRef.current = livePublicPaneStream;
  const [collapsedLiveStreamTarget, setCollapsedLiveStreamTarget] = useState<HTMLDivElement | null>(
    null
  );
  const [avatarMonitorTarget, setAvatarMonitorTarget] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const report = props.onAvatarMonitorTargetChange;
    if (!report) return;
    report(avatarMonitorActive ? avatarMonitorTarget : null);
    return () => report(null);
  }, [props.onAvatarMonitorTargetChange, avatarMonitorActive, avatarMonitorTarget, employeeId, sessionIdForStreams, effectiveRemoteDeviceId]);
  const [expandedLiveStreamTarget, setExpandedLiveStreamTarget] = useState<HTMLDivElement | null>(
    null
  );
  // Terminal and file pages keep the pane to themselves.
  const projectSurface = isTerminalVisibleInPublicPane || isRemoteScopedWorkspaceFileEditorSurface
    ? null
    : embeddableSurface([conversationFromStore, currentSession, initialSession]
        .find(candidate => candidate?.sessionContext?.projectSurface !== undefined)?.sessionContext?.projectSurface);
  const [streamPaneView, setStreamPaneView] = useStreamPaneView(projectSurface);
  const isProjectSurfaceShown = streamPaneView === 'project';
  const persistentLiveStreamHostRef = useRef<HTMLDivElement | null>(null);
  const setPersistentLiveStreamHostRef = useCallback((node: HTMLDivElement | null) => {
    persistentLiveStreamHostRef.current = node;
  }, []);
  const livePublicPaneMatchesRequestedSurface = livePublicPaneStream
    ? (isRemoteScopedWorkspaceComputerSurface && livePublicPaneStream.appId === 'desktop') ||
      (isRemoteScopedWorkspaceTerminalSurface && livePublicPaneStream.appId === 'terminal') ||
      (isRemoteScopedWorkspaceFileEditorSurface && livePublicPaneStream.appId === 'file') ||
      !isRemoteScopedWorkspaceStreamSurface
    : false;
  const livePublicPaneStreamCanSuppressDesktopAutostart = livePublicPaneStream
    ? livePublicPaneMatchesRequestedSurface &&
      (livePublicPaneStream.appId !== 'desktop' ||
        (isStreamRunning(livePublicPaneStream) && isFreshPublicVisualStream(livePublicPaneStream)))
    : false;
  const allowPublicSidebarStreamPane = shouldAllowPublicSidebarStreamPane({
    isRemoteScopedWorkspaceStreamSurface,
    isRemoteScopedWorkspaceChatSurface,
    isExistingRouteChatSession,
    hasVisibleChatMessages,
    hasExplicitStreamSelection: hasExplicitPublicStreamExpansion,
  });
  // Keep an explicit mobile thumbnail selection fullscreen after the native shell rotates the
  // WebView. Landscape width can cross the desktop breakpoint, but that must not demote the
  // user-requested fullscreen surface back into the legacy split layout.
  const shouldRenderMobileFullscreenStreamLayout = shouldUseMobileFullscreenStreamLayout({
    isCompactPublicViewport,
    isMobileEmbeddedPublicChat,
    hasExplicitStreamSelection: hasExplicitPublicStreamExpansion,
    hasLiveStream: Boolean(livePublicPaneStream),
    // An embedded chat must stay in its drawer when the outer page owns the stream.
    suppressPublicStreamPane: suppressPublicStreamPaneResolved,
  });
  const shouldRenderPublicSplitLayout = Boolean(
    allowPublicSidebarStreamPane &&
    !suppressPublicStreamPaneResolved &&
    !shouldRenderMobileFullscreenStreamLayout &&
    shouldUseDesktopSplitLayout &&
    (!isRemoteScopedWorkspaceStreamSurface || isRemoteSurfaceChatOpen) &&
    (isTerminalVisibleInPublicPane ||
      isRemoteScopedWorkspaceFileEditorSurface ||
      livePublicPaneStream)
  );
  const shouldRenderPublicStreamOnlyLayout = Boolean(
    !suppressPublicStreamPaneResolved &&
    enableInlineRemoteStreamLayout &&
    ((isRemoteScopedWorkspaceStreamSurface && !isRemoteSurfaceChatOpen) ||
      shouldRenderMobileFullscreenStreamLayout)
  );
  const shouldRenderPublicStackedStreamLayout = Boolean(
    (allowPublicSidebarStreamPane ||
      (isRemoteScopedWorkspaceStreamSurface && isRemoteSurfaceChatOpen)) &&
    !suppressPublicStreamPaneResolved &&
    enableInlineRemoteStreamLayout &&
    !shouldRenderPublicSplitLayout &&
    !shouldRenderPublicStreamOnlyLayout &&
    (isTerminalVisibleInPublicPane ||
      isRemoteScopedWorkspaceFileEditorSurface ||
      livePublicPaneStream)
  );
  useEffect(() => {
    const layout = publicSplitLayoutRef.current;
    if (!shouldRenderPublicSplitLayout || !layout || typeof ResizeObserver === 'undefined') {
      return;
    }
    const updateLayoutWidth = () => {
      const nextWidth = layout.getBoundingClientRect().width;
      if (nextWidth > 0) {
        setPublicSplitLayoutWidth(currentWidth =>
          currentWidth !== null && Math.abs(currentWidth - nextWidth) < 0.5
            ? currentWidth
            : nextWidth
        );
      }
    };
    updateLayoutWidth();
    const observer = new ResizeObserver(updateLayoutWidth);
    observer.observe(layout);
    return () => observer.disconnect();
  }, [shouldRenderPublicSplitLayout]);
  const wasRenderingPublicSplitLayoutRef = useRef(shouldRenderPublicSplitLayout);
  useEffect(() => {
    const wasRenderingPublicSplitLayout = wasRenderingPublicSplitLayoutRef.current;
    wasRenderingPublicSplitLayoutRef.current = shouldRenderPublicSplitLayout;

    if (
      !isPublicLayout ||
      !wasRenderingPublicSplitLayout ||
      shouldRenderPublicSplitLayout ||
      !livePublicPaneStream ||
      activeStreamId
    ) {
      return;
    }

    setActiveStreamId(livePublicPaneStream.streamId);
  }, [
    activeStreamId,
    isPublicLayout,
    livePublicPaneStream,
    setActiveStreamId,
    shouldRenderPublicSplitLayout,
  ]);
  const handleRemoteTerminalNavigation = useCallback(() => {
    if (terminalDialogOpen) {
      setHasExplicitPublicStreamExpansion(false);
      setTerminalDialogOpen(false);
      return;
    }
    setHasExplicitPublicStreamExpansion(true);
    setIsSplitStreamPaneCollapsed(false);
    void handleOpenTerminal();
  }, [
    handleOpenTerminal,
    setIsSplitStreamPaneCollapsed,
    setTerminalDialogOpen,
    terminalDialogOpen,
  ]);
  const publicSplitPaneAutostartSessionRef = useRef<string | null>(null);
  const publicSplitPaneAutostartTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!isRemoteScopedWorkspaceStreamSurface || typeof window === 'undefined') {
      return;
    }
    const bridge = (
      window as Window & {
        ReactNativeWebView?: { postMessage?: (value: string) => void };
      }
    ).ReactNativeWebView;
    if (typeof bridge?.postMessage !== 'function') {
      return;
    }
    bridge.postMessage(
      JSON.stringify({
        type: 'mobileRemoteSurfaceChatState',
        open: isRemoteSurfaceChatOpen,
      })
    );
  }, [isRemoteScopedWorkspaceStreamSurface, isRemoteSurfaceChatOpen]);
  const handleRemoteSurfaceOpenChat = useCallback(() => {
    if (!isRemoteScopedWorkspaceStreamSurface) {
      return;
    }
    setIsSplitStreamPaneCollapsed(false);
    setIsRemoteSurfaceChatOpen(true);
  }, [isRemoteScopedWorkspaceStreamSurface]);
  const handleNativeDesktopClosed = useCallback(() => {
    if (!isMobileNativeRuntimeView()) return;
    setActivityDialogStream(null);
    setHasExplicitPublicStreamExpansion(false);
    setIsSplitStreamPaneCollapsed(true);
    setTerminalDialogOpen(false);
    closeLiveStreamWithTracking();
    if (isRemoteScopedWorkspaceStreamSurface) setIsRemoteSurfaceChatOpen(true);
  }, [closeLiveStreamWithTracking, isRemoteScopedWorkspaceStreamSurface, setTerminalDialogOpen]);
  useEffect(() => {
    window.addEventListener('aglit:native-desktop-return-to-chat', handleNativeDesktopClosed);
    return () => window.removeEventListener('aglit:native-desktop-return-to-chat', handleNativeDesktopClosed);
  }, [handleNativeDesktopClosed]);
  const handleRemoteSurfaceToggleChat = useCallback(() => {
    if (!isRemoteScopedWorkspaceStreamSurface) {
      return;
    }
    setIsSplitStreamPaneCollapsed(false);
    setIsRemoteSurfaceChatOpen(open => !open);
  }, [isRemoteScopedWorkspaceStreamSurface]);
  useEffect(() => {
    if (!isRemoteScopedWorkspaceStreamSurface || typeof window === 'undefined') {
      return;
    }
    window.addEventListener('aglit:remote-surface-open-chat', handleRemoteSurfaceOpenChat);
    return () => {
      window.removeEventListener('aglit:remote-surface-open-chat', handleRemoteSurfaceOpenChat);
    };
  }, [handleRemoteSurfaceOpenChat, isRemoteScopedWorkspaceStreamSurface]);
  const allowRemoteSurfaceOpenChatButton =
    isRemoteScopedWorkspaceStreamSurface && !isRemoteSurfaceChatOpen;

  const splitLayoutSessionKey = sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? null;
  useEffect(() => {
    setIsSplitStreamPaneCollapsed(false);
  }, [splitLayoutSessionKey]);

  useEffect(() => {
    return () => {
      if (publicSplitPaneAutostartTimeoutRef.current) {
        clearTimeout(publicSplitPaneAutostartTimeoutRef.current);
        publicSplitPaneAutostartTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const shouldAutostartDesktopSurface =
      enablePublicDesktopAutostart &&
      (shouldUseDesktopSplitLayout ||
        (isRemoteScopedWorkspaceStreamSurface && remoteScopedSurface === 'computer'));
    if (!enableInlineRemoteStreamLayout || !shouldAutostartDesktopSurface) {
      if (publicSplitPaneAutostartTimeoutRef.current) {
        clearTimeout(publicSplitPaneAutostartTimeoutRef.current);
        publicSplitPaneAutostartTimeoutRef.current = null;
      }
      return;
    }
    const autostartSessionId = sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? null;
    if (!autostartSessionId) {
      if (publicSplitPaneAutostartTimeoutRef.current) {
        clearTimeout(publicSplitPaneAutostartTimeoutRef.current);
        publicSplitPaneAutostartTimeoutRef.current = null;
      }
      if (
        isRemoteScopedWorkspaceStreamSurface &&
        remoteScopedSurface === 'computer' &&
        publicSplitPaneAutostartSessionRef.current !== '__pending_desktop_session__'
      ) {
        publicSplitPaneAutostartSessionRef.current = '__pending_desktop_session__';
        void handleOpenComputer({ auto: true }).catch(error => {
          console.warn('[ChatDialog] Failed to auto-open desktop stream without session:', error);
          publicSplitPaneAutostartSessionRef.current = null;
        });
      }
      return;
    }
    if (livePublicPaneStreamCanSuppressDesktopAutostart || startingPublicDesktopStream) {
      if (publicSplitPaneAutostartTimeoutRef.current) {
        clearTimeout(publicSplitPaneAutostartTimeoutRef.current);
        publicSplitPaneAutostartTimeoutRef.current = null;
      }
      return;
    }
    if (publicSplitPaneAutostartSessionRef.current === autostartSessionId) {
      return;
    }

    forceHydrateLiveStreams?.(autostartSessionId, employeeId ?? null);
    publicSplitPaneAutostartSessionRef.current = autostartSessionId;
    if (
      enablePublicDesktopAutostart &&
      isRemoteScopedWorkspaceStreamSurface &&
      remoteScopedSurface === 'computer'
    ) {
      void handleOpenComputer({ auto: true }).catch(error => {
        console.warn('[ChatDialog] Failed to auto-open desktop stream:', error);
        publicSplitPaneAutostartSessionRef.current = null;
      });
    }

    return () => {
      if (publicSplitPaneAutostartTimeoutRef.current) {
        clearTimeout(publicSplitPaneAutostartTimeoutRef.current);
        publicSplitPaneAutostartTimeoutRef.current = null;
      }
    };
  }, [
    employeeId,
    forceHydrateLiveStreams,
    enablePublicDesktopAutostart,
    enableInlineRemoteStreamLayout,
    handleOpenComputer,
    isRemoteScopedWorkspaceStreamSurface,
    livePublicPaneStreamCanSuppressDesktopAutostart,
    remoteScopedSurface,
    sessionForTimeline.id,
    sessionId,
    sessionIdForStreams,
    shouldUseDesktopSplitLayout,
    startingPublicDesktopStream,
  ]);

  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const attachmentSessionId =
    sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? employeeId ?? 'pending-session';
  const attachmentKey = useAttachmentStorageKey(attachmentSessionId, effectiveRemoteDeviceId ?? null);
  const getPendingAttachments = useAttachmentStore(state => state.getPendingAttachments);
  const consumePendingAttachments = useAttachmentStore(state => state.consumePendingAttachments);
  const readAttachmentAsBase64 = useAttachmentStore(state => state.readAttachmentAsBase64);

  const sessionConfigSummary = useSessionConfigSummary({
    currentSession,
    agent,
    employeeId,
    sessionId,
    systemChatProvider,
  });

  useEffect(() => {
    if (!sessionIdForStreams) return;
    setSessionMetadata(sessionIdForStreams, employeeId, resolvedAgentName ?? null);
  }, [sessionIdForStreams, employeeId, resolvedAgentName, setSessionMetadata]);

  useEffect(() => {
    const pendingMessage = pendingWakeWordMessageDirect?.trim();
    if (!sessionIdForStreams || !pendingMessage) return;

    if (windowed && summonMessage) {
      clearWakeWordMessage(sessionIdForStreams);
      return;
    }

    clearWakeWordMessage(sessionIdForStreams);

    if (isVoiceMode) {
      const speakingDuration = lastSpeakingDurationMsRef.current;
      const displayTimeMs = Math.min(10000, Math.max(3000, speakingDuration + 1000));
      showTransientLastUserMessage(pendingMessage, { durationMs: displayTimeMs });
    }
  }, [

    windowed,
    sessionIdForStreams,
    pendingWakeWordMessageDirect,
    summonMessage,
    clearWakeWordMessage,
    isVoiceMode,
    showTransientLastUserMessage,
  ]);

  useEffect(() => {
    if (!windowed || !summonMessage) return;
    const trimmed = summonMessage.trim();
    if (!trimmed) return;

    const hasRecentMatchingUserMessage = (targetSessionId: string): boolean => {
      const candidates = [currentSession, conversationFromStore, initialSession];
      for (const candidate of candidates) {
        if (!candidate || candidate.id !== targetSessionId) {
          continue;
        }
        const messages = candidate.messages ?? [];
        for (let index = messages.length - 1; index >= 0; index -= 1) {
          const message = messages[index];
          if (!message || message.hidden === true) {
            continue;
          }
          if (message.role !== 'user') {
            break;
          }
          if (typeof message.content !== 'string' || message.content.trim() !== trimmed) {
            continue;
          }
          const timestampMs = new Date(message.timestamp).getTime();
          return !Number.isFinite(timestampMs) || Date.now() - timestampMs < 5000;
        }
      }
      return false;
    };

    const dispatchSummon = async () => {
      const ensuredSessionId = sessionIdForStreams ?? (await ensureSessionForVoice());
      if (!ensuredSessionId) {
        console.warn('[ChatDialog] sendSummonMessage: no session available');
        return;
      }

      const summonKey = `${ensuredSessionId}:${trimmed}`;
      if (consumedSummonKeysRef.current.has(summonKey)) {
        return;
      }
      const summonState = useVoiceSessionStore.getState().sessions[ensuredSessionId];
      if (
        summonState?.lastSummonKey === summonKey &&
        summonState.lastSummonAt &&
        Date.now() - summonState.lastSummonAt < 30_000
      ) {
        return;
      }
      if (hasRecentMatchingUserMessage(ensuredSessionId)) {
        consumedSummonKeysRef.current.add(summonKey);
        return;
      }

      setLastSummonKey(ensuredSessionId, summonKey, Date.now());
      consumedSummonKeysRef.current.add(summonKey);

      if (shouldShowTransientVoiceUserMessage) {
        const speakingDuration = lastSpeakingDurationMsRef.current;
        const displayTimeMs = Math.min(10000, Math.max(3000, speakingDuration + 1000));
        showTransientLastUserMessage(trimmed, { durationMs: displayTimeMs });
      }

      let summonAttachments: AttachmentPayload[] | undefined;
      const pendingAttachments = getPendingAttachments(attachmentKey);
      if (pendingAttachments.length > 0) {
        try {
          summonAttachments = await Promise.all(
            pendingAttachments.map(async pendingAttachment => {
              const base64 = await readAttachmentAsBase64(pendingAttachment.file);
              const mimeType =
                pendingAttachment.mimeType ||
                pendingAttachment.file.type ||
                'application/octet-stream';
              return {
                ...pendingAttachment,
                name: pendingAttachment.name || pendingAttachment.file.name || 'attachment',
                mimeType,
                size: pendingAttachment.size ?? pendingAttachment.file.size,
                base64,
                localUri: `data:${mimeType};base64,${base64}`,
              };
            })
          );
        } catch (error) {
          console.error('[ChatDialog] sendSummonMessage failed to read attachment:', error);
          showError(t('chat.dialogErrors.failedPrepareAttachment'));
          return;
        }
      }

      if (isVoiceMode && voiceServerLoopEnabled && !summonAttachments) {
        await sendUserText(trimmed, { source: 'summon-prop' });
        consumePendingAttachments(attachmentKey, pendingAttachments);
        return;
      }
      if (isVoiceMode) {
        await sendVoiceMessage(trimmed, { attachments: summonAttachments });
        consumePendingAttachments(attachmentKey, pendingAttachments);
        return;
      }
      await sendTextMessage(trimmed, {
        attachments: summonAttachments,
        clearMatchingDraft: true,
      });
      consumePendingAttachments(attachmentKey, pendingAttachments);
    };

    void dispatchSummon().catch(error => {
      console.error('[ChatDialog] sendSummonMessage failed:', error);
    });
  }, [
    windowed,
    summonMessage,
    sessionIdForStreams,
    isVoiceMode,
    voiceServerLoopEnabled,
    ensureSessionForVoice,
    sendUserText,
    sendVoiceMessage,
    sendTextMessage,
    getPendingAttachments,
    attachmentKey,
    readAttachmentAsBase64,
    consumePendingAttachments,
    setLastSummonKey,
    currentSession,
    conversationFromStore,
    initialSession,
    shouldShowTransientVoiceUserMessage,
    showTransientLastUserMessage,
    showError,
    t,
  ]);

  const handleAvatarRejectTool = useCallback(() => {
    if (!effectivePendingApproval) {
      return;
    }
    void requestToolRejection(effectivePendingApproval.id, {
      pendingApproval: effectivePendingApproval,
    });
  }, [effectivePendingApproval, requestToolRejection]);

  useEffect(() => {
    if (!sessionIdForStreams) return;
    setApprovalLoading(
      sessionIdForStreams,
      approvalLoadingState.isApproving,
      approvalLoadingState.isRejecting
    );
  }, [
    sessionIdForStreams,
    approvalLoadingState.isApproving,
    approvalLoadingState.isRejecting,
    setApprovalLoading,
  ]);

  const { handleCancelTodo, handleAddTodo, handleMarkTodoDone, handleCloseResources } =
    useSessionActions({
      deviceId: effectiveRemoteDeviceId,
      currentSession: currentSession ?? null,
      employeeId,
      sessionId,
      refreshQueuedMessages,
      confirmTodoCancellation,
      abortStreaming,
      showError,
      trackChatInteraction,
      settingsSessionId,
      updateSettingsSession,
    });

  const { handleAutoApproveChange, handleApproveAllTools: handleAvatarApproveAllTools } =
    useAutoApproveHandler({
      employeeId,
      sessionId: currentSession?.id ?? null,
      fallbackSessionId: sessionId ?? null,
      autoApproveTools,
      setAutoApproveTools,
      autoApproveOverrideRef,
      pendingToolApproval: effectivePendingApproval,
      requireApproval: async reason => {
        if (reason === 'Enable autopilot') {
          const allowed = await new Promise<boolean>(resolve => {
            autopilotConfirmResolverRef.current = resolve;
            setAutopilotConfirmOpen(true);
          });
          if (!allowed) {
            return false;
          }
        }
        if (isRemoteScopedLocation()) {
          return true;
        }
        if (!biometricToolApprovalEnabled || !shouldRequireTouchId()) {
          return true;
        }
        const lastAuthAt = lastAutoApproveAuthAtRef.current ?? 0;
        if (Date.now() - lastAuthAt < AUTO_APPROVE_TOUCH_ID_TTL_MS) {
          return true;
        }
        const result = await requireTouchId(reason);
        if (!result.success) {
          showError(`Touch ID is required to ${reason.toLowerCase()}.`);
          return false;
        }
        lastAutoApproveAuthAtRef.current = Date.now();
        return true;
      },
      onClearPendingApproval: () => {
        setPendingToolApproval(null);
        clearStickyApproval();
        // Keep the user's dismissal if a stale pending record replays on reconnect.
      },
      onApprovalResolved: (toolExecutionId, options) => {
        acknowledgeApprovalResolution(toolExecutionId, {
          sessionId: options?.sessionId ?? null,
        });
      },
    });
  const handleAutoApproveToggle = useCallback(
    async (enabled: boolean, source = 'unknown') => {
      trackChatInteraction('chat_autopilot_toggled', {
        source,
        enabled: enabled ? 1 : 0,
      });
      await handleAutoApproveChange(enabled);
    },
    [handleAutoApproveChange, trackChatInteraction]
  );
  const handleAutopilotConfirmClose = useCallback(
    (allowed: boolean) => {
      trackChatInteraction('chat_autopilot_confirm_closed', {
        confirmed: allowed ? 1 : 0,
      });
      if (autopilotConfirmResolverRef.current) {
        autopilotConfirmResolverRef.current(allowed);
        autopilotConfirmResolverRef.current = null;
      }
      setAutopilotConfirmOpen(false);
    },
    [trackChatInteraction]
  );
  useEscapeToClose(autopilotConfirmOpen, () => handleAutopilotConfirmClose(false), 100016);

  useEffect(() => {
    const approvalSessionId =
      effectivePendingApproval?.sessionId ?? voiceStoreSessionId ?? sessionIdForStreams ?? null;
    if (!approvalSessionId) return;
    registerApprovalHandlers(approvalSessionId, {
      onApproveTool: handleAvatarApproveTool,
      onRejectTool: handleAvatarRejectTool,
      onApproveAllTools: handleAvatarApproveAllTools,
      onViewApprovalDetails: handleAvatarViewApprovalDetails,
    });
    return () => {
      unregisterApprovalHandlers(approvalSessionId);
    };
  }, [
    effectivePendingApproval?.sessionId,
    sessionIdForStreams,
    handleAvatarApproveTool,
    handleAvatarRejectTool,
    handleAvatarApproveAllTools,
    handleAvatarViewApprovalDetails,
    voiceStoreSessionId,
  ]);

  const buildAttachmentPayloads = useCallback(
    async (pendingAttachments: PendingAttachmentState[]): Promise<AttachmentPayload[]> => {
      const attachmentPayloads: AttachmentPayload[] = [];
      for (const pendingAttachment of pendingAttachments) {
        const base64 = await readAttachmentAsBase64(pendingAttachment.file);
        const mimeType =
          pendingAttachment.mimeType || pendingAttachment.file.type || 'application/octet-stream';
        const primaryAttachmentPayload: AttachmentPayload = {
          ...pendingAttachment,
          name: pendingAttachment.name || pendingAttachment.file.name || 'attachment',
          mimeType,
          size: pendingAttachment.size ?? pendingAttachment.file.size,
          base64,
          localUri: `data:${mimeType};base64,${base64}`,
        };
        attachmentPayloads.push(primaryAttachmentPayload);

        if (isSketchAttachmentPayload(primaryAttachmentPayload)) {
          try {
            const canvasId = resolveSketchCanvasId(primaryAttachmentPayload);
            const sketchText = await pendingAttachment.file.text();
            const parsedSketch = JSON.parse(sketchText) as Record<string, unknown>;
            const rawElements = Array.isArray(parsedSketch.elements) ? parsedSketch.elements : [];

            if (rawElements.length > 0) {
              const { exportToBlob, getNonDeletedElements } =
                await import('@excalidraw/excalidraw');
              const nonDeletedElements = getNonDeletedElements(rawElements as any);

              if (Array.isArray(nonDeletedElements) && nonDeletedElements.length > 0) {
                const parsedAppState =
                  parsedSketch.appState && typeof parsedSketch.appState === 'object'
                    ? (parsedSketch.appState as Record<string, unknown>)
                    : {};
                const parsedFiles =
                  parsedSketch.files && typeof parsedSketch.files === 'object'
                    ? (parsedSketch.files as Record<string, unknown>)
                    : {};
                const viewBackgroundColor =
                  typeof parsedAppState.viewBackgroundColor === 'string'
                    ? parsedAppState.viewBackgroundColor
                    : '#ffffff';

                const pngBlob = await exportToBlob({
                  elements: nonDeletedElements as any,
                  appState: {
                    ...parsedAppState,
                    exportBackground: true,
                    exportPadding: 12,
                    viewBackgroundColor,
                  } as any,
                  files: parsedFiles as any,
                  mimeType: 'image/png',
                  quality: 1,
                });

                if (pngBlob instanceof Blob && pngBlob.size > 0) {
                  const pngName = `${canvasId}.png`;
                  const pngFile = new File([pngBlob], pngName, { type: 'image/png' });
                  const pngBase64 = await readAttachmentAsBase64(pngFile);

                  attachmentPayloads.push({
                    ...primaryAttachmentPayload,
                    name: pngName,
                    mimeType: 'image/png',
                    size: pngFile.size,
                    base64: pngBase64,
                  });
                }
              }
            }
          } catch (sketchPreviewError) {
            console.warn(
              '⚠️ [ChatDialog] Could not generate sketch PNG attachment, sending .excalidraw only:',
              sketchPreviewError
            );
          }
        }
      }
      return attachmentPayloads;
    },
    [readAttachmentAsBase64]
  );

  // The opening transcript can still contain the old question after a live
  // snapshot or a fresh history read has cleared it.
  const livePausedAction = storeSessionKey === sessionForTimeline.id &&
    storeActiveSession?.employeeId === employeeId &&
    (!effectiveRemoteDeviceId || storeActiveSession?.deviceId === effectiveRemoteDeviceId)
    ? storeActiveSession?.pausedAction
    : undefined;
  const pausedActionForInput = livePausedAction !== undefined
    ? livePausedAction
    : conversationHydratedAt > 0 && conversationFromStore?.id === sessionForTimeline.id
      ? conversationFromStore.pausedAction
      : sessionForTimeline.pausedAction;
  const pendingNativeInput = getPendingNativeInput(pausedActionForInput, sessionForTimeline.id, employeeId);
  const canReplyToNativeInput = supportsNativeChatReply(pendingNativeInput?.userInputRequest);
  const nativeReplyInFlightRef = useRef<string | null>(null);
  const [nativeReplyDraft, setNativeReplyDraft] = useState<{
    requestId: string; answers: Record<string, { answers: string[] }>;
  } | null>(null);
  const nativeReplyAnswers = nativeReplyDraft?.requestId === pendingNativeInput?.id
    ? nativeReplyDraft?.answers ?? {} : {};
  const nativeReplyQuestion = canReplyToNativeInput
    ? pendingNativeInput?.userInputRequest?.questions.find(question => !nativeReplyAnswers[question.id])
    : undefined;
  const suggestionSessionId = sessionForTimeline.id;
  // A metadata-only update can be newer than the snapshot with the longest transcript.
  const timelineContext = sessionForTimeline.sessionContext;
  const storedContext = conversationFromStore?.id === suggestionSessionId
    ? conversationFromStore.sessionContext : undefined;
  const suggestionContext = (storedContext?.followUpSuggestionsUpdatedAt ?? '') >
    (timelineContext?.followUpSuggestionsUpdatedAt ?? '') ? storedContext : timelineContext;
  const suggestionRevision = suggestionContext?.followUpSuggestionsUpdatedAt;
  const storedSuggestions = suggestionContext?.followUpSuggestions;
  const suggestionDeviceId = resolveSessionActionDeviceId(sessionForTimeline, null, effectiveRemoteDeviceId);
  const suggestionKey = JSON.stringify([suggestionDeviceId, employeeId, suggestionSessionId]);
  const latestUserTime = useMemo(() => {
    const messages = sessionForTimeline.messages ?? [];
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user' && !messages[i].hidden) return new Date(messages[i].timestamp).getTime();
    }
    return 0;
  }, [sessionForTimeline.messages]);
  const displayedSuggestions = displayedSuggestionsByChat.get(suggestionKey);
  const currentSuggestions = storedSuggestions?.length ? storedSuggestions : displayedSuggestions?.phrases;
  const currentRevision = storedSuggestions?.length ? suggestionRevision : displayedSuggestions?.revision;
  const canShowStoredSuggestions = !nativeHistoryReadOnly && !pendingNativeInput &&
    (isStoppedSession || !isChatActive) && !hasPendingApprovalSignal && !localSendActive &&
    (!currentRevision || latestUserTime <= Date.parse(currentRevision));
  useEffect(() => {
    if (localSendActive || chatSessionRecordActive ||
        (displayedSuggestions && latestUserTime > Date.parse(displayedSuggestions.revision))) {
      displayedSuggestionsByChat.delete(suggestionKey);
    }
  }, [suggestionKey, localSendActive, chatSessionRecordActive, latestUserTime, displayedSuggestions]);
  const acknowledgeDisplayedSuggestions = useCallback(() => {
    if (!canShowStoredSuggestions || !suggestionRevision || !storedSuggestions?.length || !employeeId ||
        displayedSuggestionsByChat.get(suggestionKey)?.revision === suggestionRevision) return;
    if ((runtimeAPI.hasScopedRemoteContext() || runtimeAPI.isSharedRemoteContext()) && !suggestionDeviceId) return;
    displayedSuggestionsByChat.delete(suggestionKey);
    displayedSuggestionsByChat.set(suggestionKey, { revision: suggestionRevision, phrases: storedSuggestions });
    if (displayedSuggestionsByChat.size > 64) {
      const oldest = displayedSuggestionsByChat.keys().next().value;
      if (oldest) displayedSuggestionsByChat.delete(oldest);
    }
    void runtimeAPI.instance.acknowledgeFollowUpSuggestions(suggestionSessionId, employeeId, suggestionRevision, suggestionDeviceId)
      .catch(error => console.warn('[ChatSuggestions] Acknowledgement unavailable', error));
  }, [canShowStoredSuggestions, suggestionRevision, storedSuggestions, employeeId, suggestionKey,
    suggestionSessionId, suggestionDeviceId]);

  const handleSend = useCallback(
    async (messageOverride?: string) => {
      if (modelSavePendingRef.current) return;
      const trimmedMessage = (messageOverride ?? message).trim();
      const pendingAttachments = getPendingAttachments(attachmentKey);
      const hasPendingAttachments = pendingAttachments.length > 0;
      if (nativeReplyInFlightRef.current) return;
      if (!nativeHistoryReadOnly && canReplyToNativeInput && pendingNativeInput &&
          trimmedMessage && !hasPendingAttachments) {
        const { id, sessionId: replySessionId } = pendingNativeInput;
        if (!replySessionId) {
          showError('Open the original chat to answer this question.');
          return;
        }
        const replyDeviceId = resolveSessionActionDeviceId(
          sessionForTimeline, null, effectiveRemoteDeviceId
        );
        if ((runtimeAPI.hasScopedRemoteContext() || runtimeAPI.isSharedRemoteContext()) && !replyDeviceId) {
          showError('Unable to answer because the session device could not be resolved.');
          return;
        }
        const request = pendingNativeInput.userInputRequest!;
        const question = nativeReplyQuestion;
        if (!question) return;
        const answers = { ...nativeReplyAnswers, [question.id]: { answers: [trimmedMessage] } };
        if (request.questions.some(entry => !answers[entry.id])) {
          setNativeReplyDraft({ requestId: id, answers });
          setMessage('');
          return;
        }
        nativeReplyInFlightRef.current = id;
        const replyText = request.questions.map(entry => request.questions.length > 1
          ? `${entry.header}: ${answers[entry.id].answers[0]}` : answers[entry.id].answers[0]).join('\n\n');
        const optimisticReplyId = addLocalOptimisticTextMessage(replySessionId, replyText,
          `native-input:${request.threadId}:${request.turnId}:${request.itemId}:answer`);
        setMessage(current => current.trim() === trimmedMessage ? '' : current);
        setLocalSendPending(true);
        try {
          await submitNativeInputAnswer(pendingNativeInput, answers, replyDeviceId);
          setNativeReplyDraft(null);
          void hydrateSession(replySessionId, { force: true });
        } catch (error) {
          if (optimisticReplyId) {
            clearTimeout(localOptimisticTextMessageTimersRef.current[optimisticReplyId]);
            delete localOptimisticTextMessageTimersRef.current[optimisticReplyId];
            setLocalOptimisticTextMessages(previous => previous.filter(entry =>
              entry.message.clientMessageId !== optimisticReplyId));
          }
          if (sessionIdRef.current === replySessionId) {
            setMessage(current => current || (messageOverride ?? message));
            showError(error instanceof NativeInputClosedError
              ? 'This question has closed.'
              : 'Unable to answer the question. Please try again.');
            void hydrateSession(replySessionId, { force: true });
          }
        } finally {
          if (nativeReplyInFlightRef.current === id) nativeReplyInFlightRef.current = null;
          setLocalSendPending(false);
        }
        return;
      }
      const pendingApproval = effectivePendingApproval ?? effectivePendingApproval ?? null;
      const canSubmitPendingApprovalMessage = Boolean(
        pendingApproval && trimmedMessage && !isPublicLayout
      );
      const canQueueFollowUp = canQueueActiveFollowUp({
        entry: chatActiveSessionEntry,
        message: trimmedMessage,
        isConnectionDegraded,
        hasPendingAttachments,
        isPublicLayout,
      });

      const canSubmitAttachments = hasPendingAttachments && !localSendPending;
      if (
        !canSend &&
        !canSubmitPendingApprovalMessage &&
        !canQueueFollowUp &&
        !canSubmitAttachments
      ) {
        return;
      }

      if (!isVoiceMode) reportDevVoice('chat-send-tap');
      if (trimmedMessage) { setAvatarInputActivityAt(Date.now()); setVoiceInputDetected(true); }
      const existingSessionId = sessionIdForStreams ?? currentSession?.id ?? sessionId;
      if (
        existingSessionId &&
        (runtimeAPI.hasScopedRemoteContext() || runtimeAPI.isSharedRemoteContext()) &&
        !resolveSessionActionDeviceId(
          useSessionConversationStore
            .getState()
            .getConversation(
              existingSessionId,
              effectiveRemoteDeviceId ? { deviceId: effectiveRemoteDeviceId, employeeId } : undefined
            ),
          currentSession?.id === existingSessionId ? currentSession : null,
          effectiveRemoteDeviceId
        )
      ) {
        showError('Unable to send message because the session device could not be resolved.');
        return;
      }

      if (canSubmitPendingApprovalMessage && pendingApproval && !hasPendingAttachments) {
        if (shouldShowTransientVoiceUserMessage) {
          stopTTSPlayback();
          showTransientLastUserMessage(trimmedMessage, { persistToStore: true });
        }
        const followUpText = trimmedMessage;
        setMessage('');
        consumePendingAttachments(attachmentKey, pendingAttachments);
        const rejected = await handleRejectTool(pendingApproval.id, undefined, pendingApproval);
        if (rejected) {
          clearStickyApproval();
          acknowledgeApprovalResolution(pendingApproval.id, {
            sessionId:
              pendingApproval.sessionId ?? sessionIdForStreams ?? currentSession?.id ?? sessionId,
          });
          const activeSessionId = sessionIdForStreams ?? currentSession?.id ?? sessionId ?? null;
          if (activeSessionId) {
            updateLocalSessionContext(activeSessionId, {
              awaitingUserMessage: false,
              hiddenUntilUserMessage: false,
            });
          }
          if (isVoiceMode) {
            if (voiceServerLoopEnabled) {
              if (activeSessionId) {
                markSessionActive(activeSessionId, {
                  employeeId,
                  agentName: resolvedAgentName,
                  lastActivity: Date.now(),
                  isStreaming: true,
                });
              }
              await sendUserText(followUpText, { source: 'voice-input' });
            } else {
              await sendVoiceMessage(followUpText);
            }
          } else {
            await sendTextMessage(followUpText);
          }
        }
        return;
      }

      if (canQueueFollowUp) {
        if (shouldShowTransientVoiceUserMessage) {
          stopTTSPlayback();
          showTransientLastUserMessage(trimmedMessage, { persistToStore: true });
        }
        trackChatInteraction('chat_follow_up_queued', {
          source: 'send_during_active_run',
          message_length: trimmedMessage.length,
        });
        await handleQueuePendingMessage(trimmedMessage);
        return;
      }

      const timing = !isVoiceMode && existingSessionId ? startChatTiming() : undefined;
      if (existingSessionId) bindChatTiming(existingSessionId, timing);
      let attachmentPayloads: AttachmentPayload[] = [];
      setLocalSendPending(true);
      try {
        attachmentPayloads = await prepareChatSend(trimmedMessage, setMessage, () =>
          hasPendingAttachments ? buildAttachmentPayloads(pendingAttachments) : Promise.resolve([])
        );
      } catch (error) {
        setLocalSendPending(false);
        if (timing && existingSessionId) finishChatTiming(existingSessionId, 'unhealthy', error);
        console.error('❌ [ChatDialog] Failed to read attachment:', error);
        showError(t('chat.dialogErrors.failedPrepareAttachment'));
        return;
      }

      const attachmentTypes = Array.from(
        new Set(attachmentPayloads.map(attachment => resolveAttachmentAnalyticsType(attachment)))
      );
      if (trimmedMessage.length > 0 || attachmentPayloads.length > 0) {
        trackChatInteraction('chat_message_sent', {
          source: 'send_button',
          message_length: trimmedMessage.length,
          attachment_count: attachmentPayloads.length,
          has_attachments: attachmentPayloads.length > 0 ? 1 : 0,
          attachment_types: attachmentTypes.join(',') || undefined,
        });
      }

      if (shouldShowTransientVoiceUserMessage && trimmedMessage) {
        stopTTSPlayback();
        showTransientLastUserMessage(trimmedMessage, { persistToStore: true });
        const queuedSessionId = sessionIdForStreams ?? null;
        if (queuedSessionId) {
          appendQueuedMessageLocally(trimmedMessage, queuedSessionId);
        }
      }

      setUserMessageSentCounter(prev => prev + 1);
      consumePendingAttachments(attachmentKey, pendingAttachments);
      const restoreAttachmentsAfterFailedSend = () => {
        if (pendingAttachments.length === 0) return;
        const attachmentStore = useAttachmentStore.getState();
        const currentAttachments = attachmentStore.getPendingAttachments(attachmentKey);
        const currentIds = new Set(currentAttachments.map(attachment => attachment.pendingAttachmentId));
        const missingAttachments = pendingAttachments.filter(attachment =>
          attachment.pendingAttachmentId
            ? !currentIds.has(attachment.pendingAttachmentId)
            : !currentAttachments.some(current => current.file === attachment.file)
        );
        if (!missingAttachments.length) return;
        attachmentStore.addPendingAttachments(
          attachmentKey,
          missingAttachments.map(attachment => ({
            ...attachment,
            previewUrl: attachment.previewUrl ? URL.createObjectURL(attachment.file) : undefined,
          })) as PendingAttachmentState[]
        );
      };

      let sendClientMessageId: string | null = null;
      if (
        !isVoiceMode &&
        !shouldShowTransientVoiceUserMessage &&
        trimmedMessage &&
        attachmentPayloads.length === 0
      ) {
        const optimisticSessionId =
          sessionIdForStreams ?? currentSession?.id ?? sessionId ?? sessionForTimeline.id ?? null;
        if (optimisticSessionId) {
          sendClientMessageId = addLocalOptimisticTextMessage(optimisticSessionId, trimmedMessage);
        }
      }

      try {
        if (isVoiceMode && trimmedMessage && attachmentPayloads.length === 0) {
          setMessage('');
          if (voiceServerLoopEnabled) {
            const activeSessionId = sessionIdForStreams ?? null;
            if (activeSessionId) {
              const localDispatchAt = Date.now();
              markSessionActive(activeSessionId, {
                employeeId,
                agentName: resolvedAgentName,
                lastActivity: localDispatchAt,
                isStreaming: true,
              });
              updateLocalSessionContext(activeSessionId, {
                awaitingUserMessage: false,
                hiddenUntilUserMessage: false,
              });
            }
            await sendUserText(trimmedMessage, { source: 'voice-input' });
          } else {
            const activeSessionId = sessionIdForStreams ?? currentSession?.id ?? null;
            if (activeSessionId) {
              updateLocalSessionContext(activeSessionId, {
                awaitingUserMessage: false,
                hiddenUntilUserMessage: false,
              });
            }
            await sendVoiceMessage(trimmedMessage);
          }
        } else {
          const activeSessionId =
            sessionIdForStreams ?? currentSession?.id ?? sessionId ?? sessionForTimeline.id ?? null;
          if (activeSessionId) {
            const localDispatchAt = Date.now();
            markSessionActive(activeSessionId, {
              employeeId,
              agentName: resolvedAgentName,
              lastActivity: localDispatchAt,
              isStreaming: true,
            });
            updateLocalSessionContext(activeSessionId, {
              awaitingUserMessage: false,
              hiddenUntilUserMessage: false,
            });
          }
          await handleSendMessage({
            message: trimmedMessage,
            ...(attachmentPayloads.length > 0 ? { attachments: attachmentPayloads } : {}),
            ...(sendClientMessageId ? { clientMessageId: sendClientMessageId } : {}),
            onDeliveryFailure: () => {
              if (timing && existingSessionId) finishChatTiming(existingSessionId, 'unhealthy', 'message delivery failed');
              restoreAttachmentsAfterFailedSend();
              // The text goes back to the input, so its local row must not stay in the transcript.
              if (sendClientMessageId) {
                const failedClientMessageId = sendClientMessageId;
                clearTimeout(localOptimisticTextMessageTimersRef.current[failedClientMessageId]);
                delete localOptimisticTextMessageTimersRef.current[failedClientMessageId];
                setLocalOptimisticTextMessages(previous => previous.filter(entry =>
                  entry.message.clientMessageId !== failedClientMessageId));
              }
            },
          });
        }
      } finally {
        setLocalSendPending(false);
      }
    },
    [
      canReplyToNativeInput,
      pendingNativeInput,
      nativeReplyQuestion,
      nativeReplyAnswers,
      nativeHistoryReadOnly,
      hydrateSession,
      sessionForTimeline,
      canSend,
      localSendPending,
      message,
      handleSendMessage,
      sendVoiceMessage,
      sendTextMessage,
      voiceServerLoopEnabled,
      currentSession?.id,
      currentSession,
      effectiveRemoteDeviceId,
      sessionId,
      sessionIdForStreams,
      employeeId,
      agent?.name,
      markSessionActive,
      updateLocalSessionContext,
      attachmentSessionId,
      attachmentKey,
      buildAttachmentPayloads,
      consumePendingAttachments,
      getPendingAttachments,
      showError,
      isVoiceMode,
      shouldShowTransientVoiceUserMessage,
      stopTTSPlayback,
      addLocalOptimisticTextMessage,
      appendQueuedMessageLocally,
      effectivePendingApproval,
      effectivePendingApproval,
      handleRejectTool,
      acknowledgeApprovalResolution,
      handleQueuePendingMessage,
      chatActiveSessionEntry,
      isConnectionDegraded,
      isPublicLayout,
      clearStickyApproval,
      showTransientLastUserMessage,
      trackChatInteraction,
    ]
  );

  const handleQueue = useCallback(
    async (messageOverride?: string) => {
      const trimmedMessage = (messageOverride ?? message).trim();
      if (trimmedMessage.length > 0) {
        trackChatInteraction('chat_follow_up_queued', {
          source: 'queue_button',
          message_length: trimmedMessage.length,
        });
      }
      await handleQueueMessage(trimmedMessage);
    },
    [handleQueueMessage, message, trackChatInteraction]
  );
  const { handleHeaderMicToggle } = useChatVoiceControls({
    employeeId,
    mode,
    isOpen,
    isVoiceMode,
    setIsVoiceMode,
    recordingState,
    startRecording,
    stopRecording,
    setIdle,
    windowed,
    ensureSessionForVoice,
    setPreferredUIMode,
    setVoiceTranscription,
    stopTTSPlayback,
    showError,
    voiceModeTransitioningRef,
    voiceModeOverrideRef,
    skipIntroOnToggleRef,
    autoSpeakStartRef,
    voiceTranscriptionTimerRef,
    sessionIdForStreams,
    setDictating,
    voiceSessionId,
    voiceCommand,
    clearVoiceCommand,
    dictationCommand,
    clearDictationCommand,
    isMicMuted,
    setIsMicMuted,
  });

  const {
    effectiveSessionId,
    sessionIsActive,
    stopAvailable,
    showQueuePendingButton,
    sendDisabled,
  } = useChatInputRuntimeState({
    // Pending dispatch is local intent, even while the prior turn still appears idle.
    localSendPending: (localSendActive || queueing) && !locallyAborted,
    sessionIdForStreams,
    currentSessionId: currentSession?.id ?? null,
    sessionId,
    loading,
    hasExecutingToolExecution,
    awaitingUserMessage,
    isChatActive,
    wasManuallyStoppedSession,
    effectivePendingApprovalPending: effectivePendingApproval?.status === 'pending',
    currentSessionHasPausedAction: Boolean(
      currentSession?.pausedAction ?? sessionForTimeline?.pausedAction
    ),
    isVoiceMode,
    message,
    isVisiblePendingApprovalPending: effectivePendingApproval?.status === 'pending',
    canSend,
    hasPendingApprovalForMessage: Boolean(
      (effectivePendingApproval ?? effectivePendingApproval) && message.trim().length > 0
    ),
  });

  const providerQuotaNotice = providerQuotaDialog
    ? {
        label:
          providerQuotaDialog.kind === 'account'
            ? t('chat.providerQuotaNotice.accountVerificationRequired')
            : t('chat.providerQuotaNotice.quotaReached'),
        onClick: openProviderQuotaDialog,
      }
    : null;
  // Empty new chats hydrate with zero messages. Treating that as input loading
  // turns Send into Stop and swallows the first user message.
  const shouldShowHydrationAsInputLoading =
    Boolean(props.conversationLoading) &&
    hydratingSession &&
    !isPublicLayout &&
    !hasHydratedSessionActivity;

  const { handleReportIssue, handleAgentClick } = useChatHeaderActions({
    employeeId,
    agentName: resolvedAgentName,
    resolvedAgentName,
    currentSessionId: currentSession?.id ?? null,
    sessionIdForStreams,
    sessionId,
    setCurrentView,
    showInfo,
    showError,
  });

  const mainPanelMaxHeightClass = useUniversalWindowedSizing
    ? 'max-h-full'
    : 'max-h-[calc(100vh-96px)]';
  const chromeClasses = useCardChrome
    ? 'border border-slate-700/60 bg-slate-950/90 shadow-[0_35px_120px_rgba(14,84,143,0.45)]'
    : '';
  const overlayChromeClass = useOverlayChrome ? 'chat-dialog-overlay' : '';
  const mainPanelClasses = [
    'flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
    chromeClasses,
    overlayChromeClass,
    mainPanelMaxHeightClass,
    containerClassName || '',
    shouldRenderMobileFullscreenStreamLayout
      ? 'fixed inset-0 z-[80] h-[100dvh] max-h-none w-screen rounded-none bg-black'
      : 'relative',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  const canUseSessionActions = Boolean(effectiveSessionId && allowSessionActions);
  const chatModelSettings = currentSession?.sessionContext?.providerSettings;
  const chatModelDefaults = resolvedApiAgent?.providerSettings ?? agent?.providerSettings;
  // Mini Computer stores the employee's model at chat creation. Its runner
  // inherits the current employee default until a chat names its own account.
  const hasChatModelSelection = Boolean(chatModelSettings?.chatEndpointId || (
    !isMobileNativeRuntimeView() && chatModelSettings?.chatModel &&
    (chatModelSettings.chatModel !== chatModelDefaults?.chatModel || chatModelSettings.chatProvider !== chatModelDefaults?.chatProvider)
  ));
  const chatModelPicker: ChatModelPickerProps | undefined = settingsSessionId && employeeId && !nativeHistoryReadOnly ? {
    employeeId,
    deviceId: effectiveRemoteDeviceId,
    defaults: chatModelDefaults,
    value: {
      ...(hasChatModelSelection ? chatModelSettings : {}),
      reasoningEffort: currentSession?.sessionContext?.reasoningEffortOverride ?? undefined,
    },
    // A running turn is released and continued on the new model by the backend.
    disabled: !canUseSessionActions || localSendPending || modelSavePending,
    onChange: async selection => {
      if (modelSavePendingRef.current) throw new Error('Wait for the current model selection to save.');
      modelSavePendingRef.current = true;
      setModelSavePending(true);
      try {
        await saveChatModelSelection(employeeId, effectiveRemoteDeviceId, settingsSessionId, selection);
        updateLocalSessionContext(settingsSessionId, {
          providerSettings: { ...chatModelSettings, chatProvider: selection.chatProvider, chatModel: selection.chatModel,
            chatEndpointId: selection.chatEndpointId, useModelProxy: selection.useModelProxy, reasoningEffort: selection.reasoningEffort },
          reasoningEffortOverride: selection.reasoningEffort ?? null,
        });
        // A private chat has a scoped native history. Reconcile the saved
        // selection just as reopening the chat does, without switching chats.
        if (isMobileNativeRuntimeView() && sessionIdRef.current === settingsSessionId)
          hydrateSessionRequestRef.current(settingsSessionId);
      } finally {
        modelSavePendingRef.current = false;
        setModelSavePending(false);
      }
    },
  } : undefined;
  const canOpenComputerControl = Boolean(
    desktopStream?.streamId || canUseSessionActions || isDesktopSplitLayout
  );
  const { voiceControls } = useChatSettingsVoiceControls({
    setTTSVolume,
    ttsVolume,
    isVoiceMode,
    isMicMuted,
    recordingState,
    micAudioLevel,
    isWakeWordListening,
    isApprovalListening,
    handleHeaderMicToggle,
    selectedAudioDeviceId,
    selectedAudioOutputDeviceId,
    handleAudioDeviceSelect,
    handleAudioOutputDeviceSelect,
  });

  const [suggestionContainer, setSuggestionContainer] = useState<HTMLDivElement | null>(null);
  const timelineSessionId = sessionIdForStreams ?? sessionForTimeline.id;
  const timelineExecutionStatus = chatActiveSessionEntry?.executionStatus ?? null;
  const timelineUserStopped = locallyAborted || wasManuallyStoppedSession || Boolean(chatActiveSessionEntry?.recentStopAt);
  const taskTriggerBanner = useMemo(() => linkedTaskId ? (
    <TaskTriggerSettingsCard taskId={linkedTaskId} sessionId={timelineSessionId}
      employeeId={employeeId} deviceId={effectiveRemoteDeviceId} />
  ) : null, [linkedTaskId, timelineSessionId, employeeId, effectiveRemoteDeviceId]);
  const dialogHandlesHandoff = Boolean(isOpen && !nativeHistoryReadOnly && handoffSessionId &&
    handoffEmployeeId && handoffDeviceId && handoffTaskId === linkedTaskId &&
    conversationSessionKey === timelineSessionId && effectiveRemoteDeviceId && employeeId);
  const taskActionCard = useMemo(() => linkedTaskId ? (
    <TaskAdmissionBanner taskId={linkedTaskId} sessionId={timelineSessionId} employeeId={employeeId}
      dialogHandlesHandoff={dialogHandlesHandoff}
      executionStatus={timelineExecutionStatus} userStopped={timelineUserStopped}
      awaitingClarification={awaitingUserMessage} deviceId={effectiveRemoteDeviceId} />
  ) : null, [linkedTaskId, timelineSessionId, employeeId, timelineExecutionStatus, timelineUserStopped,
    awaitingUserMessage, effectiveRemoteDeviceId, dialogHandlesHandoff]);
  const canShowTaskReview = isOpen && !nativeHistoryReadOnly && !stopAvailable && !isChatActive &&
    !localSendPending && !shouldShowHydrationAsInputLoading;
  const reviewSessionId = sessionTitleSource?.id ?? sessionId;
  const canonicalReviewSessionId = persistedTaskMetadata?.chatSessionId;
  const reviewEmployeeId = sessionTitleSource?.employeeId ?? employeeId;
  const queuedTodosReviewable = hasReviewableTodos(queuedMessages);
  const reviewRead = useMemo(() => canShowTaskReview && linkedTaskId && reviewSessionId && reviewEmployeeId &&
    (!canonicalReviewSessionId || canonicalReviewSessionId === reviewSessionId) &&
    persistedTaskMetadata?.status === 'ready_for_review' && ratingTaskId !== linkedTaskId ? {
      sessionId: reviewSessionId,
      employeeId: reviewEmployeeId,
      deviceId: effectiveRemoteDeviceId ?? undefined,
      queuedTodosReviewable,
    } : null, [canShowTaskReview, linkedTaskId, reviewSessionId, reviewEmployeeId, canonicalReviewSessionId,
    persistedTaskMetadata?.status, ratingTaskId, effectiveRemoteDeviceId, queuedTodosReviewable]);
  // The conversation a confirmed read belongs to. A re-read after the to-dos change keeps
  // the card up until it answers, instead of hiding it for the length of a remote read.
  const reviewReadKey = reviewRead ? JSON.stringify([reviewRead.sessionId, reviewRead.employeeId, reviewRead.deviceId ?? null]) : null;
  const [confirmedReviewKey, setConfirmedReviewKey] = useState<string | null>(null);
  useEffect(() => {
    if (!reviewRead || !reviewReadKey) return;
    const controller = new AbortController();
    const { sessionId, employeeId, deviceId } = reviewRead;
    void (async () => {
      // The assigned computer may be restarting for an update; try again before giving up.
      for (const delay of [0, 2_000, 5_000, 15_000]) {
        if (delay) await new Promise(resolve => window.setTimeout(resolve, delay));
        if (controller.signal.aborted) return;
        try {
          const items = await readFreshReviewTodos({ sessionId, employeeId, deviceId, signal: controller.signal });
          if (controller.signal.aborted) return;
          const reviewable = hasReviewableTodos(items);
          setConfirmedReviewKey(current => reviewable ? reviewReadKey : current === reviewReadKey ? null : current);
          return;
        } catch (error) {
          if (controller.signal.aborted) return;
          console.warn('[ChatDialog] Task review to-do read failed', {
            taskId: linkedTaskId, sessionId, employeeId, deviceId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })();
    return () => controller.abort();
  }, [reviewRead, reviewReadKey, linkedTaskId]);
  // The task status comes from a cached read refreshed by device change events. Read it again
  // when this chat's run ends, so a task that just became ready for review offers Complete.
  const reviewStatusIdle = canShowTaskReview && Boolean(linkedTaskId);
  const wasReviewStatusIdle = useRef(reviewStatusIdle);
  useEffect(() => {
    const becameIdle = reviewStatusIdle && !wasReviewStatusIdle.current;
    wasReviewStatusIdle.current = reviewStatusIdle;
    if (becameIdle && persistedTaskMetadata?.status !== 'ready_for_review') void refreshReviewStatus();
  }, [reviewStatusIdle, persistedTaskMetadata?.status, refreshReviewStatus]);
  const taskReviewCard = useMemo(() => canShowTaskReview && linkedTaskId && (
    (persistedTaskMetadata?.status === 'ready_for_review' &&
      (ratingTaskId === linkedTaskId || (reviewReadKey && confirmedReviewKey === reviewReadKey))) ||
    (persistedTaskMetadata?.status === 'completed' && ratingTaskId === linkedTaskId)
  ) ? (
    <TaskReviewCompletion key={linkedTaskId} verified={ratingTaskId === linkedTaskId} taskId={linkedTaskId} employeeId={employeeId} deviceId={effectiveRemoteDeviceId}
      onVerified={() => { setRatingTaskId(linkedTaskId); void refreshReviewStatus(); }}
      onCompleted={() => { setRatingTaskId(null); void refreshReviewStatus(); }}
      onError={showError} />
  ) : null, [canShowTaskReview, linkedTaskId, persistedTaskMetadata?.status, ratingTaskId, reviewReadKey, confirmedReviewKey,
    employeeId, effectiveRemoteDeviceId,
    setRatingTaskId, refreshReviewStatus, showError]);
  const handoffHistory = useHandoffHistory(sessionForTimeline, OLDER_SESSION_HISTORY_PAGE_SIZE, hasOlderHistory);
  const displayedTimeline = useMemo(() => handoffHistory.messages.length || handoffHistory.tools.length
    ? {
        ...sessionForTimeline,
        messages: [...handoffHistory.messages, ...sessionForTimeline.messages],
        toolExecutions: [...handoffHistory.tools, ...sessionForTimeline.toolExecutions],
      }
    : sessionForTimeline, [handoffHistory.messages, handoffHistory.tools, sessionForTimeline]);
  const timelinePane = (
    <NativeUserInputScopeContext.Provider value={pendingNativeInput?.sessionId ? {
      employeeId: pendingNativeInput.employeeId,
      sessionId: pendingNativeInput.sessionId,
      deviceId: effectiveRemoteDeviceId ?? undefined,
    } : undefined}>
    <div ref={timelineContainerRef} className="flex flex-1 min-h-0 w-full flex-col overflow-hidden">
      {handoffNotice && handoffSessionId ? (
        <div role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs text-amber-900">
          {handoffNotice}{' '}
          <button
            type="button"
            className="inline-flex min-h-10 items-center px-2 font-semibold underline"
            onClick={() => setHandoffRetry(attempt => attempt + 1)}
          >
            Retry opening chat
          </button>
        </div>
      ) : handoffRelayed ? (
        <div role="status" className="border-b border-gray-200 bg-gray-50 px-4 py-2 text-center text-xs text-gray-600">
          Viewing this handed-off task through another team computer. Pair this browser with the computer holding it to reply.
        </div>
      ) : null}
      <TextChatTimeline
        deviceId={effectiveRemoteDeviceId}
        sessionId={sessionIdForStreams ?? sessionForTimeline.id}
        employeeId={employeeId}
        followUpSuggestionsRef={!nativeHistoryReadOnly && (canReplyToNativeInput || (windowed && canShowStoredSuggestions))
          ? setSuggestionContainer : undefined}
        followUpHelperText={!nativeHistoryReadOnly && canReplyToNativeInput && (pendingNativeInput?.userInputRequest?.questions.length ?? 0) > 1
          ? nativeReplyQuestion?.question : undefined}
        taskTriggerBanner={taskTriggerBanner}
        sessionProp={displayedTimeline}
        pendingToolApproval={effectivePendingApproval}
        pendingNativeInput={pendingNativeInput ?? null}
        approvingToolId={approvingToolId}
        onReviewPendingApproval={handleAvatarViewApprovalDetails}
        pendingApprovalCard={pendingApprovalCard}
        showTaskCompletionSummary={Boolean(linkedTaskId && persistedTaskMetadata?.status === 'completed')}
        taskReviewCard={taskReviewCard}
        todos={queuedMessages}
        agentOverride={agent ?? undefined}
        conversationOnly={props.conversationOnly}
        conversationLoading={
          !props.suppressConversationLoadingState &&
          Boolean(props.conversationLoading) &&
          !hasHydratedSessionActivity
        }
        isRequestInFlight={loading || localSendPending}
        localUserMessagePending={localSendPending}
        userMessageSentCounter={userMessageSentCounter}
        isDialogOpen={isOpen}
        hidePrewarmGreeting={hidePrewarmGreeting}
        filteredExamplePhrases={
          seededExamplePhrases.length > 0 ? seededExamplePhrases :
            isDeviceOncall(voiceStoreSessionId) ? [...ASK_ONCALL_PHRASES] : examplePhrases
        }
        onExamplePhraseSelect={handleExamplePhraseClick}
        showExampleChipsInEmptyState
        compactSizing={useUniversalWindowedSizing}
        hasOlderHistory={hasOlderHistory || handoffHistory.hasOlder}
        onlyOlderTools={
          activeHistoryState?.hasOlderToolExecutions === true &&
          !activeHistoryState.hasOlderMessages && !handoffHistory.hasOlder
        }
        // This chat's own older pages come first; the previous owner's history
        // drives the header only once they are exhausted, so one state shows.
        loadingOlderHistory={hasOlderHistory
          ? loadingOlderHistory || activeHistoryState?.reconnectingOlder === true
          : handoffHistory.loading}
        olderHistoryLoadFailed={hasOlderHistory
          ? activeHistoryState?.olderLoadFailed === true
          : Boolean(handoffHistory.unavailable)}
        olderHistoryUnavailable={hasOlderHistory ? null : handoffHistory.unavailable}
        olderHistoryReconnectingTo={hasOlderHistory
          ? activeHistoryState?.reconnectingOlder ? agent?.name || currentSession?.agentName || 'computer' : null
          : handoffHistory.reconnectingTo}
        skippedHistoryHandoffIds={handoffHistory.skippedHandoffIds}
        olderHistoryVersion={handoffHistory.version}
        onSkipOlderHistory={!hasOlderHistory && handoffHistory.canSkip ? handoffHistory.skip : undefined}
        onLoadOlderHistory={hasOlderHistory ? loadOlderHistory : handoffHistory.retry}
        onReadingHistoryChange={props.onReadingHistoryChange}
        taskActionCard={taskActionCard}
      />
    </div>
    </NativeUserInputScopeContext.Provider>
  );

  const thumbnailOpenRequest = useRef(0);
  useEffect(() => {
    return () => { thumbnailOpenRequest.current += 1; };
  }, [effectiveRemoteDeviceId, employeeId, sessionIdForStreams]);
  const handleCollapsedPreviewExpand = useCallback(
    (previewSessionId: string, stream: LiveStream) => {
      const request = ++thumbnailOpenRequest.current;
      if (openRegisteredDeviceStream(stream, employeeId)) return;
      if (shouldOpenCollapsedPreviewHistory(stream)) {
        setActivityDialogStream(stream);
        return;
      }
      const clickAction = resolveCollapsedPreviewClickAction(stream);
      if (clickAction === 'open-terminal-dialog') {
        const descriptor: TerminalSessionDescriptor = {
          sessionId: stream.sessionId || previewSessionId,
          streamId: stream.streamId,
          terminalSessionId: stream.windowId || stream.streamId,
          employeeId: stream.employeeId || employeeId,
        };
        setThumbnailTerminalSession(descriptor);
        setPreferredRemoteChatTerminalSession(descriptor.sessionId, descriptor);
        void handleOpenTerminal();
        return;
      }
      if (clickAction === 'open-file-dialog') {
        setFilePreviewStream(stream);
        return;
      }
      const targetSessionId = stream.sessionId || previewSessionId;
      const streamOwner = sharedParticipants.find(participant =>
        participant.sessionId === targetSessionId &&
        (!stream.employeeId || participant.employeeId === stream.employeeId)
      ) ?? (effectiveRemoteDeviceId && (!stream.employeeId || stream.employeeId === employeeId)
        ? { employeeId, deviceId: effectiveRemoteDeviceId }
        : null);
      const openAudit = () => {
        if (thumbnailOpenRequest.current === request) setActivityDialogStream(stream);
      };
      if (!streamOwner && effectiveRemoteDeviceId) {
        if (stream.targetAvailability === 'unavailable') openAudit();
        else showInfo('The live target device is unavailable. Reconnect it and try again.');
        return;
      }
      const openDesktop = (target: LiveStream) => {
        if (openNativeMobileDesktop(target)) return;
        setActivityDialogStream(null);
        if (onRequestStreamSelect) {
          onRequestStreamSelect(streamOwner ?? undefined);
          return;
        }
        openLiveStreamWithTracking(target.sessionId || targetSessionId, target.streamId, 'activity_preview');
      };
      if (clickAction === 'open-desktop-fullscreen') {
        if (stream.targetAvailability === 'unavailable') openAudit();
        else openDesktop(desktopStreamForTarget(stream, stream));
        return;
      }
      if (clickAction === 'focus-target') {
        if (stream.type && stream.type !== 'app' && stream.type !== 'browser') {
          openAudit();
          return;
        }
        void openStreamAuditTarget({
          stream,
          employeeId: stream.employeeId || employeeId,
          sessionId: targetSessionId,
          deviceId: streamOwner?.deviceId,
          onFocused: () => {
            if (thumbnailOpenRequest.current !== request) return;
            setActivityDialogStream(null);
            openDesktop(desktopStreamForTarget({ ...stream, sessionId: targetSessionId }, desktopStream));
          },
          onOpenAudit: openAudit,
          onFocusError: showInfo,
        });
      }
    },
    [
      desktopStream,
      effectiveRemoteDeviceId,
      employeeId,
      handleOpenComputer,
      handleOpenTerminal,
      isDesktopSplitLayout,
      onRequestStreamSelect,
      openLiveStreamWithTracking,
      sharedParticipants,
      showInfo,
    ]
  );

  useEffect(() => {
    const openThumbnail = (event: Event) => {
      const detail = (event as CustomEvent<{ type?: string; streamId?: string }>).detail;
      if (event.defaultPrevented || detail?.type !== 'live_stream_thumbnail_open') return;
      const stream = orderedStreams.find(value => value.streamId === detail.streamId);
      if (!stream) return;
      event.preventDefault();
      handleCollapsedPreviewExpand(stream.sessionId || sessionId || '', stream);
    };
    const sessions = new Set([sessionId, ...orderedStreams.map(stream => stream.sessionId)].filter((id): id is string => Boolean(id)));
    for (const id of sessions) window.addEventListener(`aglit-session-event-${id}`, openThumbnail);
    return () => { for (const id of sessions) window.removeEventListener(`aglit-session-event-${id}`, openThumbnail); };
  }, [sessionId, orderedStreams, handleCollapsedPreviewExpand]);

  const terminalStreamsForChat = useMemo(
    () =>
      orderedStreams.filter(
        stream => resolveCollapsedPreviewClickAction(stream) === 'open-terminal-dialog'
      ),
    [orderedStreams]
  );

  const auditStreams = useMemo(
    () => orderedStreams.filter(canRenderInLiveStreamSurface),
    [orderedStreams]
  );
  const emptyWindow = useWebChatDockStore(state => windowed && !sessionForTimeline.messages?.length
    ? state.chats.find(item => item.isNewWindow && item.sessionId === settingsSessionId &&
        item.employeeId === employeeId && (item.deviceId ?? null) === (effectiveRemoteDeviceId ?? null))
    : undefined);
  const showTodoReassign = !emptyWindow && !!(chatModelPicker && canUseSessionActions && employeeId && settingsSessionId);
  const visibleCollapsedStreams = useMemo(
    () => getVisibleCollapsedStreams({
      orderedStreams,
      includeDesktopStream: !props.additionalStreamPreview,
    }),
    [orderedStreams, props.additionalStreamPreview]
  );

  const isPersistentLiveStreamExpanded = Boolean(
    !avatarMonitorActive && livePublicPaneStream &&
    !isRemoteScopedWorkspaceFileEditorSurface &&
    !isTerminalVisibleInPublicPane &&
    (shouldRenderPublicStreamOnlyLayout ||
      shouldRenderPublicSplitLayout ||
      shouldRenderPublicStackedStreamLayout)
  );

  const chatPaneContent = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">

        {/* Keep previews above the same continuous avatar backdrop. */}
        {!(isVoiceMode && avatarVisible) && (visibleCollapsedStreams.length > 0 || props.additionalStreamPreview) ? (
          <div
            className={
              isPublicLayout || windowed
                ? 'relative z-30 flex shrink-0 items-center justify-start px-3 pt-2 pb-1'
                : 'relative z-30 flex shrink-0 items-center justify-start px-2 pt-2 pb-1'
            }
          >
            <StreamPreviewTray>
                {visibleCollapsedStreams.map(stream => {
                  const previewSessionId = stream.sessionId ?? sessionIdForStreams ?? null;
                  if (!previewSessionId) return null;
                  return (
                    <CollapsedStreamPreview
                      key={`${previewSessionId}:${stream.streamId}`}
                      sessionId={previewSessionId}
                      streamId={stream.streamId}
                      stream={stream}
                      platform={
                        isDesktopStream(stream)
                          ? (stream.desktopPlatform ?? effectiveRemoteDevice?.platform)
                          : null
                      }
                      displayName={
                        isDesktopStream(stream)
                          ? ((!stream.registeredDeviceId || stream.registeredDeviceId === effectiveRemoteDeviceId
                              ? effectiveRemoteDevice?.deviceName
                              : null) ??
                            stream.displayName ??
                            stream.windowName ??
                            stream.appName ??
                            null)
                          : (stream.displayName ?? stream.windowName ?? stream.appName ?? null)
                      }
                      deviceId={effectiveRemoteDeviceId}
                      previewImageSrc={
                        isDesktopStream(stream) && stream.status === 'running' &&
                        (!stream.registeredDeviceId || stream.registeredDeviceId === effectiveRemoteDeviceId)
                          ? effectiveRemoteDesktopPreviewSrc
                          : null
                      }
                      emphasized={useUniversalWindowedSizing && !isMiniChatDialog}
                      selected={stream.streamId === livePublicPaneStream?.streamId}
                      allowLiveWebRtcPreview={
                        !isVoiceMode &&
                        !isPublicLayout &&
                        !suppressPublicStreamPaneResolved &&
                        !isPersistentLiveStreamExpanded &&
                        !isDesktopStream(stream)
                      }
                      liveSurfaceTargetRef={
                        !isVoiceMode &&
                        stream.streamId === livePublicPaneStream?.streamId &&
                        !suppressPublicStreamPaneResolved &&
                        !isPersistentLiveStreamExpanded &&
                        !isDesktopStream(stream)
                          ? setCollapsedLiveStreamTarget
                          : undefined
                      }
                      onExpand={() => handleCollapsedPreviewExpand(previewSessionId, stream)}
                      onOpenAudit={() => {
                        thumbnailOpenRequest.current += 1;
                        setActivityDialogStream(stream);
                      }}
                    />
                  );
                })}
                {props.additionalStreamPreview}
            </StreamPreviewTray>
          </div>
        ) : null}
      <div className="relative flex min-h-0 flex-1 flex-col">
      {showVoiceAvatarToggle && isVoiceMode && (
        <div className="absolute right-3 bottom-0 z-20 flex h-9 w-14 items-center justify-center rounded-t-xl border border-b-0 border-black/15 bg-white shadow-sm">
        <button
          type="button"
          role="switch"
          aria-label="Avatar mode"
          aria-checked={avatarVisible}
          title="Avatar mode"
          onClick={() => setAvatarVisible(value => !value)}
          className="relative inline-flex h-6 w-10 items-center rounded-full border border-black/15 p-0.5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
          style={{ backgroundColor: avatarVisible ? '#111' : '#d4d4d4' }}
        >
          <span aria-hidden="true" className="flex h-[18px] w-[18px] items-center justify-center rounded-full bg-white text-black shadow-sm transition-transform" style={{ transform: avatarVisible ? 'translateX(16px)' : 'translateX(0)' }}><UserRound size={12} strokeWidth={1.8} /></span>
        </button>
        </div>
      )}
      {isVoiceMode && avatarVisible && (
        <div className="absolute inset-0 z-10 flex flex-col overflow-hidden">
          <AvatarRoom background={avatarSettings.background}
            avatar={<AvatarScene actions={avatarSettings.actions} activeAction={avatarSettings.activeAction} asset={avatarSettings.avatar} background={{ color: 'transparent' }} speaking={effectiveTTSPlaying} listening={recordingState === 'recording' && micAudioLevel > 0.08 && !effectiveTTSPlaying} processing={effectiveLoading && !effectiveTTSPlaying} inputActivityAt={avatarInputActivityAt} audioLevel={outputAudioLevel} />}
            desktop={<div ref={setAvatarMonitorTarget} className="h-full w-full" />}
            onOpenComputer={() => { setAvatarVisible(false); if (desktopStream) handleCollapsedPreviewExpand(desktopStream.sessionId || sessionIdForStreams || sessionId || '', desktopStream); else void handleOpenComputerWithSplitReveal(); }}
          />
        </div>
      )}
      <div className={isVoiceMode && avatarVisible ? 'invisible pointer-events-none relative flex flex-1 min-h-0 flex-col' : 'relative flex flex-1 min-h-0 flex-col'} aria-hidden={isVoiceMode && avatarVisible || undefined} inert={isVoiceMode && avatarVisible || undefined}>


        <div
          className={`flex flex-1 min-h-0 min-w-0 flex-col pb-1 ${
            useUniversalWindowedSizing ? 'px-1 pt-1' : 'px-1 pt-3 sm:px-3'
          }`}
        >
          <div
            className={`flex flex-1 min-h-0 flex-col ${
              useUniversalWindowedSizing ? 'gap-0' : 'gap-3'
            }`}
          >
            {timelinePane}
          </div>
        </div>
      </div>
      </div>
      </div>

      <footer
        className={`${
          isPublicLayout
            ? 'flex-none border-t border-neutral-200 bg-white'
            : 'flex-none border-t border-slate-800/60 bg-slate-900/80'
        } ${
          useUniversalWindowedSizing
            ? isPublicLayout
              ? 'px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
              : 'px-2 py-2'
            : 'px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:pb-[max(1rem,env(safe-area-inset-bottom))] sm:pt-4'
        } ${windowed && !isMiniChatDialog ? 'chat-chrome-main-gradient rounded-b-[16px]' : ''}`}
      >
        {isMobileEmbeddedPublicChat && isVoiceMode &&
          (recordingState === 'idle' || recordingState === 'connecting') && (
          <p role="status" className="mb-2 text-center text-xs text-neutral-600">Connecting Voice…</p>
        )}
        {isVoiceMode && recordingState === 'recording' && !voiceInputDetected && (
          <p role="status" aria-live="polite" className={isPublicLayout ? 'mb-2 text-center text-xs text-neutral-600' : 'mb-2 text-center text-xs text-slate-300'}>
            You can speak now
          </p>
        )}
        {audioPlayback ? (
          <SessionAudioPlayer playback={audioPlayback} onDismiss={dismissAudioPlayback} />
        ) : null}
        {emptyWindow && chatModelPicker && canUseSessionActions && (
          <EmptyWindowControls key={emptyWindow.sessionId} chat={emptyWindow} model={chatModelPicker}
            folder={sessionForTimeline.sessionContext?.projectFolderName}
            disabled={Boolean(message || localSendPending || modelSavePending || stopAvailable)} />
        )}
        <ChatInputPanel
          sessionId={sessionIdForStreams ?? voiceSessionId}
          attachmentStorageKey={attachmentKey}
          showUnsafeWarning={false}
          followUpMessage={message}
          awaitingSuggestedReply={canReplyToNativeInput}
          suggestedFollowUpsContainer={canReplyToNativeInput || windowed ? suggestionContainer : null}
          suggestedFollowUps={nativeHistoryReadOnly ? undefined : canReplyToNativeInput
            ? nativeReplyQuestion?.options?.map(option => option.label) : canShowStoredSuggestions
            ? currentSuggestions
            : undefined}
          onSuggestedFollowUpsDisplayed={canShowStoredSuggestions ? acknowledgeDisplayedSuggestions : undefined}
          placeholder={messagePlaceholder}
          onMessageChange={setMessage}
          onAbort={!nativeHistoryReadOnly && stopAvailable && !(canReplyToNativeInput && message.trim()) ? abortStreaming : undefined}
          onSendClick={messageOverride => void handleSend(messageOverride)}
          followUpDisabled={nativeHistoryReadOnly || modelSavePending || (sendDisabled && !canReplyToNativeInput)}
          showEnqueueButtonOverride={showQueuePendingButton && !canReplyToNativeInput && !modelSavePending}
          layout={inlineMode ? 'inline' : 'default'}
          voiceInputMode={resolvedVoiceInputMode}
          voiceAvailable={voiceAvailable && !nativeHistoryReadOnly}
          voiceModeActiveOverride={isVoiceMode}
          allowAppCapture={resolvedAllowAppCapture}
          allowCameraCapture={resolvedAllowCameraCapture}
          allowAudioCapture={resolvedAllowAudioCapture}
          allowVideoCapture={resolvedAllowVideoCapture}
          allowSketchCapture={resolvedAllowSketchCapture}
          isLoadingOverride={
            effectiveLoading ||
            shouldShowHydrationAsInputLoading ||
            localSendActive ||
            stopAvailable
          }
          quotaNotice={providerQuotaNotice ?? undefined}
          modelPicker={canUseSessionActions ? undefined : chatModelPicker}
          todo={{
            onEnqueueClick: canReplyToNativeInput ? handleSend : handleQueue,
            onQueuePendingMessage: canReplyToNativeInput ? handleSend : handleQueuePendingMessage,
            onOpenDialogRequest: () => {
              trackChatInteraction('chat_queue_dialog_opened', {
                source: 'chat_input',
              });
              void refreshQueuedMessages(undefined, { onOpen: true });
            },
            queueing,
            queuedMessages,
            taskId: linkedTaskId || undefined,
            taskCompletionStatus: closedTaskStatus,
            completionPending: Boolean(linkedTaskId && taskMetadataPending),
            dialogProps: {
              sessionId: sessionIdForStreams,
              showReassignHint: showTodoReassign,
              quickActions: <div className="max-sm:[&_form>div:first-child]:flex-wrap">
                {showTodoReassign ? (
                  <div className="pb-2">
                    <TaskReassignForm
                      // The chat's settings arrive after the first render; the bar restarts from them when they do.
                      key={`${effectiveRemoteDeviceId}:${employeeId}:${settingsSessionId}:${JSON.stringify([chatModelPicker.value, (chatModelSettings as { autoCompactTokens?: number | null } | undefined)?.autoCompactTokens ?? null])}`}
                      inline
                      initialSelection={chatModelPicker.value}
                      modelDefaults={chatModelPicker.defaults}
                      onSaveModel={chatModelPicker.onChange}
                      disabled={chatModelPicker.disabled}
                      currentEmployeeName={resolvedAgentName}
                      taskId={linkedTaskId ?? undefined}
                      scope={{ deviceId: effectiveRemoteDeviceId ?? undefined, employeeId, sessionId: settingsSessionId }}
                    />
                  </div>
                ) : null}
                {linkedTaskId && employeeId && sessionIdForStreams && !nativeHistoryReadOnly ? (
                  closedTaskStatus ? <ClosedTodoTaskActions
                    key={linkedTaskId}
                    status={closedTaskStatus}
                    taskId={linkedTaskId}
                    employeeId={employeeId}
                    deviceId={effectiveRemoteDeviceId ?? undefined}
                    sessionId={sessionIdForStreams}
                    onReopened={task => {
                      void applyTaskState(task);
                      void refreshQueuedMessages();
                    }}
                  /> : <TodoTaskActions
                    key={linkedTaskId}
                    row={{
                      deviceId: effectiveRemoteDeviceId ?? '',
                      employeeId,
                      sessionId: sessionIdForStreams,
                      taskId: linkedTaskId,
                      ticketId: persistedTaskMetadata?.ticketLabel || embeddedTaskMetadata.ticketLabel || undefined,
                    }}
                    onResolved={() => {
                      void refreshQueuedMessages();
                      void refreshReviewStatus();
                    }}
                  />
                ) : null}
              </div>,
              onCancelTodo: handleCancelTodo,
              onMarkTodoDone: handleMarkTodoDone,
              onAddTodo: handleAddTodo,
            },
          }}
        />
      </footer>
    </div>
  );

  const publicStreamPaneCloseLabel =
    isRemoteScopedWorkspaceStreamSurface && isRemoteSurfaceChatOpen
      ? 'Close chat'
      : isTerminalVisibleInPublicPane
        ? 'Close terminal'
        : 'Close desktop';
  const handleClosePublicStreamPane = useCallback(() => {
    if (isMobileNativeRuntimeView() && !(isRemoteScopedWorkspaceStreamSurface && isRemoteSurfaceChatOpen)) {
      handleNativeDesktopClosed();
      return;
    }
    if (isRemoteScopedWorkspaceStreamSurface && isRemoteSurfaceChatOpen) {
      setIsRemoteSurfaceChatOpen(false);
      setIsSplitStreamPaneCollapsed(false);
      return;
    }
    setIsSplitStreamPaneCollapsed(true);
    if (isTerminalVisibleInPublicPane) {
      setTerminalDialogOpen(false);
      return;
    }
    closeLiveStreamWithTracking();
  }, [
    closeLiveStreamWithTracking,
    handleNativeDesktopClosed,
    isRemoteScopedWorkspaceStreamSurface,
    isRemoteSurfaceChatOpen,
    isTerminalVisibleInPublicPane,
    setTerminalDialogOpen,
  ]);

  const handlePublicChatBack = useCallback(() => {
    if (shouldRenderPublicSplitLayout) {
      handleClosePublicStreamPane();
      return;
    }
    onBack?.();
  }, [handleClosePublicStreamPane, onBack, shouldRenderPublicSplitLayout]);

  const remoteNewChatHref = useMemo(() => {
    if (!isRemoteScopedPublicLayout || !effectiveRemoteDeviceId) {
      return null;
    }
    return buildRemoteAccessViewPath(effectiveRemoteDeviceId, {
      page: 'new-chat',
      sessionId: null,
    });
  }, [effectiveRemoteDeviceId, isRemoteScopedPublicLayout]);
  const handleLogoNewChatClick = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>) => {
      if (
        !remoteNewChatHref ||
        !effectiveRemoteDeviceId ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      event.preventDefault();
      pushRemoteRoute({
        deviceId: effectiveRemoteDeviceId,
        view: 'new-chat',
        sessionId: null,
      });
    },
    [effectiveRemoteDeviceId, pushRemoteRoute, remoteNewChatHref]
  );

  const closePublicStreamPaneButton = (
    <button
      type="button"
      onClick={event => {
        event.stopPropagation();
        handleClosePublicStreamPane();
      }}
      onMouseDown={event => event.stopPropagation()}
      onPointerDown={event => event.stopPropagation()}
      className={`absolute top-2 inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-black/80 text-white shadow-xl backdrop-blur transition hover:border-white/30 hover:bg-black/95 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 ${
        livePublicPaneStream && !isProjectSurfaceShown ? 'right-11' : 'right-2'
      }`}
      style={{ zIndex: 999 }}
      title={publicStreamPaneCloseLabel}
      aria-label={publicStreamPaneCloseLabel}
    >
      <X className="h-4 w-4" />
    </button>
  );
  const mobileLandscapeStreamBackButton = isMobileLandscapeSplitViewport && !isMobileNativeRuntimeView() ? (
    <button
      type="button"
      onClick={event => {
        event.stopPropagation();
        handlePublicChatBack();
      }}
      onMouseDown={event => event.stopPropagation()}
      onPointerDown={event => event.stopPropagation()}
      className="absolute left-2 top-2 inline-flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-slate-950/90 text-2xl leading-none text-slate-100 shadow-xl backdrop-blur transition hover:border-white/30 hover:bg-slate-900 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
      style={{ zIndex: 999 }}
      title={t('chatHeader.goBack')}
      aria-label={t('chatHeader.goBack')}
    >
      ‹
    </button>
  ) : null;
  const mobileStreamOnlyBackButton =
    isCompactPublicViewport && shouldRenderPublicStreamOnlyLayout && !isMobileNativeRuntimeView() ? (
      <button
        type="button"
        onClick={event => {
          event.stopPropagation();
          handleClosePublicStreamPane();
        }}
        onMouseDown={event => event.stopPropagation()}
        onPointerDown={event => event.stopPropagation()}
        className="absolute left-[max(0.75rem,env(safe-area-inset-left))] top-[max(0.75rem,env(safe-area-inset-top))] inline-flex h-11 w-11 items-center justify-center text-3xl leading-none text-white drop-shadow-[0_1px_2px_rgba(2,6,23,0.72)] transition hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"
        style={{ zIndex: 999 }}
        title="Exit live stream"
        aria-label="Exit live stream"
      >
        ‹
      </button>
    ) : null;

  const publicStreamPane = (
    <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden">
      {shouldRenderPublicSplitLayout ? mobileLandscapeStreamBackButton : null}
      {mobileStreamOnlyBackButton}
      {shouldRenderPublicSplitLayout ? closePublicStreamPaneButton : null}
      {projectSurface ? (
        <ProjectSurfacePane
          key={projectSurface.url}
          surface={projectSurface}
          controlSession={sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? undefined}
          view={streamPaneView}
          onViewChange={setStreamPaneView}
          onBack={
            isProjectSurfaceShown && shouldRenderPublicStreamOnlyLayout && isMobileNativeRuntimeView()
              ? handleClosePublicStreamPane
              : undefined
          }
        />
      ) : null}
      {isProjectSurfaceShown ? null : isRemoteScopedWorkspaceFileEditorSurface ? (
        <RemoteFileEditorPage
          employeeId={employeeId ?? null}
          sessionId={sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? null}
          onBack={isMobileEmbeddedPublicChat ? handlePublicChatBack : undefined}
          onOpenChat={handleRemoteSurfaceOpenChat}
          chatOpen={isRemoteSurfaceChatOpen}
        />
      ) : isTerminalVisibleInPublicPane ? (
        <TerminalMirroringDialog
          isOpen={true}
          isPublicLayout={true}
          embedded
          targetSessionId={resolveStreamSessionId(
            sessionIdForStreams,
            sessionForTimeline.id,
            sessionId
          )}
          employeeId={employeeId ?? null}
          allowSessionActions={allowSessionActions}
          showInfo={showInfo}
          executeTool={executeTool}
          allowOpenChatButton={allowRemoteSurfaceOpenChatButton}
          chatOpen={isRemoteSurfaceChatOpen}
          onOpenChat={handleRemoteSurfaceOpenChat}
          onToggleChat={handleRemoteSurfaceToggleChat}
          ensureSessionId={ensureSessionForVoice}
          initialTerminalSession={preferredTerminalSession}
          availableTerminalStreams={terminalStreamsForChat}
          onClose={() => setTerminalDialogOpen(false)}
          useUniversalWindowedSizing={useUniversalWindowedSizing}
        />
      ) : livePublicPaneStream ? (
        <div ref={setExpandedLiveStreamTarget} className="min-h-0 w-full min-w-0 flex-1" />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-black px-6 text-slate-200">
          <div className="flex max-w-sm flex-col items-center gap-3 text-center">
            <Loader2
              className={`h-8 w-8 text-slate-300 ${startingPublicDesktopStream ? 'animate-spin' : ''}`}
            />
            <div className="text-sm font-medium">
              {startingPublicDesktopStream
                ? t('chat.desktopMirroring.startingDesktopStreamEllipsis')
                : t('chat.desktopMirroring.waitingForDesktopStream')}
            </div>
            <div className="text-xs text-slate-400">
              {publicDesktopStreamError || t('chat.desktopMirroring.hostCaptureHint')}
            </div>
            <button
              type="button"
              onClick={() => {
                void handleOpenComputerWithSplitReveal();
              }}
              disabled={startingPublicDesktopStream || !canUseSessionActions}
              className={`mt-1 rounded-full px-4 py-2 text-xs font-semibold transition disabled:opacity-60 ${
                'border border-slate-700/70 bg-slate-900/70 text-slate-100 hover:bg-slate-800'
              }`}
            >
              {startingPublicDesktopStream
                ? t('chat.desktopMirroring.startingButton')
                : t('chat.desktopMirroring.retryStart')}
            </button>
          </div>
        </div>
      )}
    </div>
  );

  const shouldMountLiveSurface = !isMobileNativeRuntimeView() || avatarMonitorActive ||
    isPersistentLiveStreamExpanded || Boolean(collapsedLiveStreamTarget);
  const persistentLiveStreamSurface =
    livePublicPaneStream && !suppressPublicStreamPaneResolved && shouldMountLiveSurface ? (
      <PersistentLiveStreamSurface
        target={
          avatarMonitorActive ? avatarMonitorTarget : isPersistentLiveStreamExpanded ? expandedLiveStreamTarget : collapsedLiveStreamTarget
        }
        surfaceRef={setPersistentLiveStreamHostRef}
        passThroughPointerEvents={avatarMonitorActive || (isMiniChatDialog && !isPersistentLiveStreamExpanded)}
        transitionName={desktopStreamTransitionName(
          sessionId ?? sessionForTimeline.id ?? sessionIdForStreams ?? 'pending'
        )}
      >
        <LiveStreamWindow
          event={livePublicPaneStream}
          attachmentStorageKey={attachmentKey}
          attachmentSessionId={
            sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? undefined
          }
          signalingSessionId={
            sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? undefined
          }
          deviceId={effectiveRemoteDeviceId ?? undefined}
          variant={isPersistentLiveStreamExpanded ? 'full' : 'preview'}
          allowPreviewWebRtc={!isPersistentLiveStreamExpanded}
          compact={!isPersistentLiveStreamExpanded}
          isFullscreenOverride={
            isPersistentLiveStreamExpanded && shouldRenderPublicStreamOnlyLayout
          }
          showControls={isPersistentLiveStreamExpanded}
          showFooter={isPersistentLiveStreamExpanded}
          borderless={true}
          fullBleed={avatarMonitorActive}
          lockStreamTarget={avatarMonitorActive || !isRemoteScopedWorkspaceStreamSurface}
          showDeviceSelector={!avatarMonitorActive && isRemoteScopedWorkspaceStreamSurface}
          className="h-full w-full overflow-hidden border-0 bg-transparent shadow-none"
          suppressInteractionBlockedNotice={!isPersistentLiveStreamExpanded}
          suppressInternalLandscapeRotation={isMobileLandscapeSplitViewport}
          suppressStatusOverlay={!isPersistentLiveStreamExpanded}
          onToggleFullscreen={() => {
            if (isPersistentLiveStreamExpanded && isMobileNativeRuntimeView()) {
              handleNativeDesktopClosed();
              return;
            }
            setHasExplicitPublicStreamExpansion(value => !value);
          }}
          onClose={handleClosePublicStreamPane}
          onOpenStream={openLiveStreamWithTracking}
          availableVisualStreams={orderedStreams}
          allowOpenChatButton={isPersistentLiveStreamExpanded && allowRemoteSurfaceOpenChatButton}
          onOpenChat={handleRemoteSurfaceOpenChat}
          onOpenComputer={() => {
            void handleOpenComputerWithSplitReveal();
          }}
          onOpenTerminal={handleOpenTerminal}
          showDesktopActionControls={isPersistentLiveStreamExpanded}
          showAppPickerControl={false}
        />
      </PersistentLiveStreamSurface>
    ) : null;

  const chatHeader = headerOverride ? (
    headerOverride
  ) : !hideHeader ? (
    <DesktopChatHeader
      deviceId={effectiveRemoteDeviceId}
      agent={agent}
      employeeId={employeeId}
      resolvedAgentName={resolvedAgentName}
      allowSessionActions={allowSessionActions}
      currentSession={currentSession}
      initialSession={initialSession ?? null}
      variant={windowed ? 'windowed' : headerVariant}
      suppressBorder={suppressHeaderBorder}
      compactMobilePublicHeader={isMobileEmbeddedPublicChat && shouldRenderPublicSplitLayout}
      onBack={
        !windowed && isPublicLayout && !isMobileLandscapeSplitViewport
          ? isMobileEmbeddedPublicChat
            ? handlePublicChatBack
            : (onBack ?? undefined)
          : undefined
      }
      chatTitle={sessionTitle}
      taskIcon={persistedTaskMetadata?.icon}
      onExpand={undefined}
      onAgentClick={allowAgentNavigation ? handleAgentClick : undefined}
      logoHref={remoteNewChatHref}
      onLogoClick={remoteNewChatHref ? handleLogoNewChatClick : undefined}
      autopilotEnabled={autoApproveTools}
      onAutopilotToggle={value => {
        void handleAutoApproveToggle(value, 'header');
      }}
      sessionId={effectiveSessionId}
      isVoiceMode={isVoiceMode}
      onReportIssue={handleReportIssue}
      onCloseWindow={windowed ? resetAndClose : undefined}
      onOpenComputer={
        isPublicLayout && !suppressPublicStreamPaneResolved
          ? handleOpenComputerWithSplitReveal
          : undefined
      }
      computerDisabled={suppressPublicStreamPaneResolved || !canOpenComputerControl}
      computerActive={!suppressPublicStreamPaneResolved && effectivePublicComputerButtonActive}
      onOpenTerminal={
        isPublicLayout && !suppressPublicStreamPaneResolved
          ? handleRemoteTerminalNavigation
          : undefined
      }
      terminalActive={!suppressPublicStreamPaneResolved && effectiveTerminalButtonActive}
      terminalDisabled={suppressPublicStreamPaneResolved || !allowSessionActions}
    />
  ) : null;

  const mainPanel = (
    <div
      data-aglit-mobile-stream-surface={isPublicLayout ? 'true' : undefined}
      className={`${mainPanelClasses} ${''}`}
    >
      {!shouldRenderPublicSplitLayout &&
      !shouldRenderPublicStreamOnlyLayout &&
      !shouldRenderPublicStackedStreamLayout
        ? chatHeader
        : null}
      {shouldRenderPublicStreamOnlyLayout ||
      shouldRenderPublicSplitLayout ||
      shouldRenderPublicStackedStreamLayout ? (
        <div
          ref={publicSplitLayoutRef}
          className={`aglit-public-stream-chat-layout flex min-h-0 min-w-0 flex-1 overflow-hidden ${
            shouldRenderPublicStackedStreamLayout
              ? 'aglit-public-stream-chat-layout-stacked flex-col'
              : isMobileLandscapeSplitViewport
                ? 'flex-row'
                : 'flex-col md:flex-row'
          }`}
          style={
            shouldRenderPublicSplitLayout && true
              ? { background: '#020617' }
              : undefined
          }
        >
          <section
            className={`aglit-public-stream-pane flex min-h-0 min-w-0 bg-transparent ${
              shouldRenderPublicStackedStreamLayout
                ? 'h-[min(46dvh,420px)] min-h-[220px] flex-none border-b border-slate-800/70'
                : `flex-1 ${
                    shouldRenderPublicSplitLayout
                      ? isMobileLandscapeSplitViewport
                        ? 'flex-none'
                        : 'md:flex-none'
                      : ''
                  }`
            }`}
            style={{
              // The chat pane owns its minimum width. When the split container is
              // narrower than the viewport-based percentage estimate, let the
              // stream yield the remaining space instead of clipping chat controls.
              flexShrink: shouldRenderPublicSplitLayout ? 1 : undefined,
              ...(shouldRenderPublicSplitLayout && isMobileLandscapeSplitViewport
                ? {
                    flexBasis: `calc(${effectiveMobileLandscapeStreamPercent}% - ${PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX / 2}px)`,
                    maxWidth: `calc(${effectiveMobileLandscapeStreamPercent}% - ${PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX / 2}px)`,
                  }
                : {}),
              ...(shouldRenderPublicSplitLayout && !isMobileLandscapeSplitViewport
                ? {
                    flexBasis: `calc(${effectiveDesktopStreamPercent}% - ${PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX / 2}px)`,
                    maxWidth: `calc(${effectiveDesktopStreamPercent}% - ${PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX / 2}px)`,
                  }
                : {}),
              ...({}),
            }}
          >
            {publicStreamPane}
          </section>
          {shouldRenderPublicSplitLayout && isMobileLandscapeSplitViewport ? (
            <button
              type="button"
              aria-label="Resize stream and chat panes"
              onPointerDown={handleMobileSplitResizePointerDown}
              className="aglit-public-stream-resize-handle relative z-20 flex w-7 flex-none cursor-col-resize touch-none items-center justify-center border-0 bg-slate-950 text-neutral-400 outline-none transition hover:bg-slate-900 focus-visible:ring-2 focus-visible:ring-neutral-300/70"
            >
              <span className="h-12 w-1 rounded-full bg-neutral-400/45" />
            </button>
          ) : shouldRenderPublicSplitLayout ? (
            <button
              type="button"
              aria-label="Resize stream and chat panes"
              onPointerDown={handleDesktopSplitResizePointerDown}
              className="aglit-public-stream-resize-handle relative z-20 hidden w-7 flex-none cursor-col-resize touch-none items-center justify-center border-0 bg-slate-950 text-neutral-400 outline-none transition hover:bg-slate-900 focus-visible:ring-2 focus-visible:ring-neutral-300/70 md:flex"
            >
              <span className="h-14 w-1 rounded-full bg-neutral-400/45" />
            </button>
          ) : null}
          {shouldRenderPublicSplitLayout ? (
            <aside
              className={`aglit-public-chat-pane flex min-h-0 flex-col overflow-hidden border-neutral-200 bg-white text-neutral-950 ${
                isMobileLandscapeSplitViewport
                  ? 'w-auto flex-none rounded-none border-l'
                  : 'w-full rounded-[24px] border md:flex-none'
              }`}
              style={{
                // Keep the composer fully visible; the adjacent stream is the
                // flexible pane when the available split width contracts.
                flexShrink: 0,
                ...(isMobileLandscapeSplitViewport
                  ? {
                      flexBasis: `calc(${100 - effectiveMobileLandscapeStreamPercent}% - ${PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX / 2}px)`,
                      maxWidth: `calc(${100 - effectiveMobileLandscapeStreamPercent}% - ${PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX / 2}px)`,
                    }
                  : {}),
                ...(!isMobileLandscapeSplitViewport
                  ? {
                      flexBasis: `calc(${100 - effectiveDesktopStreamPercent}% - ${PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX / 2}px)`,
                      maxWidth: `calc(${100 - effectiveDesktopStreamPercent}% - ${PUBLIC_CHAT_SPLIT_GUTTER_WIDTH_PX / 2}px)`,
                    }
                  : {}),
                minWidth: isMobileLandscapeSplitViewport
                  ? `${PUBLIC_CHAT_MOBILE_LANDSCAPE_MIN_WIDTH_PX}px`
                  : `${PUBLIC_CHAT_SIDEBAR_MIN_WIDTH_PX}px`,
                background: '#ffffff',
              }}
            >
              {chatHeader}
              {chatPaneContent}
            </aside>
          ) : shouldRenderPublicStackedStreamLayout ? (
            <div className="aglit-public-chat-pane aglit-public-chat-pane-stacked flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white text-neutral-950">
              {chatHeader}
              {chatPaneContent}
            </div>
          ) : null}
        </div>
      ) : (
        chatPaneContent
      )}
      {persistentLiveStreamSurface}
    </div>
  );

  const dialogContent = (
    <div
      className={`relative flex h-full flex-1 min-h-0 min-w-0 ${
        isPublicLayout
          ? 'max-h-full w-full overflow-hidden'
          : 'overflow-visible max-h-[calc(100vh-64px)] max-w-[1100px] w-full mx-auto px-6 sm:px-8'
      }`}
    >
      {mainPanel}
    </div>
  );

  const renameDialog = <ChatRenameDialog {...renameDialogProps} />;

  const deleteDialog = (
    <ChatDeleteDialog
      isOpen={deleteDialogOpen}
      onClose={() => {
        trackChatInteraction('chat_delete_dialog_closed', {});
        setDeleteDialogOpen(false);
      }}
      sessionId={currentSession?.id ?? sessionId ?? null}
      employeeId={employeeId}
      beforeDelete={abortStreaming}
      onDeleted={() => {
        trackChatInteraction('chat_deleted', {});
        setMessage('');
        if (onChatDeleted) {
          onChatDeleted();
        } else {
          resetAndClose();
        }
      }}
      sessionTitle={stripPastedTags(sessionTitle)}
    />
  );

  const dismissApprovalDialog = useCallback(() => {
    dismissApproval();
    clearStickyApproval();
    setShowAvatarApprovalDialog(false);
  }, [clearStickyApproval, dismissApproval, setShowAvatarApprovalDialog]);

  const shouldRenderTerminalDialog = Boolean(terminalDialogOpen && !isTerminalVisibleInPublicPane);
  const expandedDialogStream = activityDialogStream;
  const shouldRenderExpandedStreamDialog = expandedDialogStream !== null;
  const expandedStreamParticipant = sharedParticipants.find(
    participant => participant.sessionId === expandedDialogStream?.sessionId
  );
  const terminalParticipant = sharedParticipants.find(
    participant => participant.sessionId === thumbnailTerminalSession?.sessionId
  );
  const expandedStreamDialog = shouldRenderExpandedStreamDialog ? (
    <StreamAuditDialog
      isOpen={true}
      stream={expandedDialogStream}
      interactionBlocked={Boolean(
        !isPublicLayout && shouldShowApprovalDialog && effectivePendingApproval
      )}
      sessionId={
        expandedDialogStream?.sessionId ??
        resolveStreamSessionId(sessionIdForStreams, sessionForTimeline.id, sessionId)
      }
      employeeId={expandedStreamParticipant?.employeeId ?? employeeId ?? null}
      deviceId={expandedStreamParticipant?.deviceId ?? effectiveRemoteDeviceId}
      onClose={() => {
        setActivityDialogStream(null);
      }}
    />
  ) : null;
  const terminalStreamDialog = shouldRenderTerminalDialog ? (
    <TerminalMirroringDialog
      isOpen={true}
      isPublicLayout={isSplitLayoutEnabled}
      targetSessionId={
        terminalParticipant?.sessionId ??
        resolveStreamSessionId(sessionIdForStreams, sessionForTimeline.id, sessionId)
      }
      employeeId={terminalParticipant?.employeeId ?? employeeId ?? null}
      deviceId={terminalParticipant?.deviceId ?? effectiveRemoteDeviceId}
      allowSessionActions={allowSessionActions}
      showInfo={showInfo}
      executeTool={executeTool}
      ensureSessionId={ensureSessionForVoice}
      initialTerminalSession={thumbnailTerminalSession ?? preferredTerminalSession}
      availableTerminalStreams={terminalStreamsForChat}
      onClose={() => {
        setThumbnailTerminalSession(null);
        setTerminalDialogOpen(false);
      }}
      useUniversalWindowedSizing={useUniversalWindowedSizing}
    />
  ) : null;

  const settingsDialogPortal = (
    <ChatSettingsDialogPortal
      sessionId={settingsSessionId}
      chatModelPicker={chatModelPicker}
      employeeId={employeeId}
      allowSessionActions={canUseSessionActions}
      sessionIsActive={sessionIsActive}
      onCloseResources={canUseSessionActions ? handleCloseResources : undefined}
      onSaveChatTitle={canRename ? handleSaveChatTitle : undefined}
      onDeleteChat={canUseSessionActions ? () => setDeleteDialogOpen(true) : undefined}
      onAutoApproveChange={value => {
        void handleAutoApproveToggle(value, 'settings_dialog');
      }}
      onAgentViewUserActionsChange={setShareUserActionsWithAgent}
      onTrackInteraction={trackChatInteraction}
      sessionConfigSummary={sessionConfigSummary}
      toolSummary={toolSummary}
      sessionProfiles={sessionProfiles}
      autoApproveTools={autoApproveTools}
      allowAgentViewUserActions={shareUserActionsWithAgent}
      showHiddenMessages={showHiddenMessages}
      chatTitle={sessionTitle}
      renameSaving={renameInProgress}
      voiceControls={voiceControls}
      analyticsContext={{
        chatSurface: analyticsSurface,
        chatMode: analyticsChatMode,
        sessionId: analyticsSessionId,
        employeeId: analyticsEmployeeId,
      }}
      participants={sharedParticipants}
      auditStreams={auditStreams}
      onOpenAuditStream={setActivityDialogStream}
      deviceId={effectiveRemoteDeviceId}
    />
  );
  const remoteCameraProviderProps = {
    sessionId: sessionId ?? null,
    employeeId: employeeId ?? null,
    onCameraRequest: handleRemoteCameraRequest,
    onCameraError: handleRemoteCameraError,
    onApprovalControls: handleRemoteCameraApprovalControls,
  } as const;

  if (!isOpen) {
    return null;
  }

  const persistentPresentationContent = preserveLiveStreamOnPresentationChange ? (
    <div
      className={`relative flex h-full w-full min-h-0 min-w-0 flex-1 ${
        isPublicLayout ? 'max-h-full overflow-hidden' : ''
      }`}
      style={{ borderRadius: windowed && useCardChrome ? '16px' : 'inherit' }}
    >
      <div
        className="relative flex h-full w-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        style={
          windowed
            ? {
                ...({}),
                background: useCardChrome
                  ? 'linear-gradient(135deg, rgba(15, 23, 42, 0.98) 0%, rgba(30, 41, 59, 0.98) 100%)'
                  : 'transparent',
                borderRadius: useCardChrome ? '16px' : 'inherit',
                border: useCardChrome
                  ? '1px solid rgba(148, 163, 184, 0.2)'
                  : 'none',
                boxShadow: useCardChrome
                  ? '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
                  : 'none',
              }
            : undefined
        }
      >
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{mainPanel}</div>
      </div>
    </div>
  ) : null;

  const mainContent = preserveLiveStreamOnPresentationChange ? (
    persistentPresentationContent
  ) : windowed ? (
    <div
      className="relative h-full w-full"
      style={{ borderRadius: useCardChrome ? '16px' : 'inherit' }}
    >
      <div
        className="relative w-full h-full flex flex-col overflow-hidden"
        style={{
          ...({}),
          background: useCardChrome
            ? 'linear-gradient(135deg, rgba(15, 23, 42, 0.98) 0%, rgba(30, 41, 59, 0.98) 100%)'
            : 'transparent',
          borderRadius: useCardChrome ? '16px' : 'inherit',
          border: useCardChrome
            ? '1px solid rgba(148, 163, 184, 0.2)'
            : 'none',
          boxShadow: useCardChrome
            ? '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
            : 'none',
        }}
      >
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">{mainPanel}</div>
      </div>
    </div>
  ) : (
    dialogContent
  );

  return (
    <RemoteCameraProvider {...remoteCameraProviderProps}>
      <>
        {mainContent}
        {isPublicLayout || windowed ? settingsDialogPortal : null}
        {renameDialog}
        {deleteDialog}
        {isOpen && employeeId && deviceId && sessionIdForStreams ? (
          <MobileApprovalResourceIntent
            key={`${employeeId}:${deviceId}:${sessionIdForStreams}`}
            employeeId={employeeId}
            deviceId={deviceId}
            sessionId={sessionIdForStreams}
          />
        ) : null}
        {(
          <ChatToolApprovalDialog
            taskId={linkedTaskId}
            ticketId={persistedTaskMetadata?.ticketLabel || embeddedTaskMetadata.ticketLabel}
            taskTitle={persistedTaskTitle || embeddedTaskMetadata.title || sessionTitle}
            pendingApproval={effectivePendingApproval && approvalResourceFromSnapshot
              ? { ...effectivePendingApproval, approvalResource: approvalResourceFromSnapshot }
              : effectivePendingApproval}
            shouldShow={isOpen && shouldShowApprovalDialog}
            approvalExecution={approvalMockExecution}
            approvalRequestText={approvalRequestText}
            approvalPreview={approvalPreview}
            sessionId={sessionIdForStreams}
            employeeId={employeeId}
            deviceId={deviceId}
            isApproving={approvalLoadingState.isApproving}
            isRejecting={approvalLoadingState.isRejecting}
            trackChatInteraction={trackChatInteraction}
            onDismiss={dismissApprovalDialog}
            onApproveTool={handleApproveTool}
            onRejectTool={handleRejectTool}
          />
        )}
        <ChatReasoningDialogs
          employeeId={employeeId}
          deviceId={deviceId}
          isAssistantReasoningOpen={isAssistantReasoningOpen}
          assistantReasoningMessages={assistantReasoningMessages}
          fallbackToolExecutions={sessionForTimeline?.toolExecutions ?? []}
          formatTimestamp={DEFAULT_FORMAT_TIMESTAMP}
          sessionId={sessionIdForStreams}
          compact={useUniversalWindowedSizing}
          scrollRef={assistantReasoningScrollRef}
          pendingToolApproval={effectivePendingApproval}
          approvingToolId={approvingToolId}
          quotaNotice={providerQuotaNotice ?? undefined}
          reasoningSelectedTool={reasoningSelectedTool}
          onCloseAssistantReasoning={handleCloseAssistantReasoning}
          onSelectReasoningTool={setReasoningSelectedTool}
          setActiveStreamId={setActiveStreamId}
          trackChatInteraction={trackChatInteraction}
        />
        {(
          <ProviderQuotaDialog
            isOpen={providerQuotaDialogOpen}
            dialog={providerQuotaDialog}
            onClose={dismissProviderQuotaDialog}
            onAbortStreaming={abortStreaming}
          />
        )}
        {(
          <ChatAutopilotConfirmDialog
            isOpen={autopilotConfirmOpen}
            onResolve={handleAutopilotConfirmClose}
          />
        )}
        {rejectReasonDialog}
        {terminalStreamDialog}
        {expandedStreamDialog}
        <FilePreviewDialog
          isOpen={Boolean(filePreviewStream)}
          stream={filePreviewStream}
          sessionId={sessionIdForStreams ?? sessionForTimeline.id ?? sessionId}
          deviceId={effectiveRemoteDeviceId}
          onClose={() => setFilePreviewStream(null)}
        />
      </>
    </RemoteCameraProvider>
  );
});
