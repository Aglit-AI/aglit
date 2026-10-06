import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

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
import { Loader2, X } from 'lucide-react';

import analyticsService from '../../../analytics';
import { runtimeAPI } from '../../../api/runtime-api';
import { buildRemoteAccessViewPath, getRemoteRouteState } from '../../../config/api';
import { isElectronDesktopContext } from '../../../config/app-execution-context';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import { useConversationPipeline } from '../../../hooks/useConversationPipeline';
import { useEscapeToClose } from '../../../hooks/useEscapeToClose';
import { useOAuthRealtimeVoice } from '../../../hooks/useOAuthRealtimeVoice';
import { useOAuthVoiceTimeline } from '../../../hooks/useOAuthVoiceTimeline';
import { usePersistedTaskMetadata } from '../../../hooks/usePersistedTaskTitle';
import { useTaskProjectChat } from '../../../hooks/useTaskProjectChat';
import { useToast } from '../../../hooks/useToast';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useVoicePlayback } from '../../../hooks/useVoicePlayback';
import { useWorkspaceThemeStyle } from '../../../hooks/useWorkspaceBranding';
import { useTypedTranslation } from '../../../i18n';
import { RemoteFileEditorPage } from '../../../pages/RemoteFileEditorPage';
import { type Agent, useAgentStore } from '../../../stores/agentStore';
import { useAttachmentStore } from '../../../stores/attachmentStore';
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
import {
  findManagedAgentByIdentity,
  resolveManagedAgentSource,
} from '../../../utils/aglitWorkspace';
import { resolveConversationDisplayTitle } from '../../../utils/conversationDisplayTitle';
import { ENABLE_VOICE_SERVER_LOOP } from '../../../utils/debugFlags';
import { detectMobileEmbed } from '../../../utils/mobileEmbed';
import { resolveSessionTaskId } from '../../../utils/persistedTaskTitle';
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
import { CollapsedStreamPreview } from '../live-stream/CollapsedStreamPreview';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import { PersistentLiveStreamSurface } from '../live-stream/PersistentLiveStreamSurface';
import { canRenderInLiveStreamSurface } from '../live-stream/liveStreamSurfaceEligibility';
import {
  ensurePersistentMiniStreamDestination,
  resolvePersistentLiveStreamSelection,
} from '../live-stream/persistentLiveStreamSelection';
import { useAssignedStreamDevices } from '../live-stream/useAssignedStreamDevices';
import { desktopStreamTransitionName } from '../multi-chat/chatPresentationTransition';
import { openStreamAuditTarget } from '../multi-chat/streamAuditNavigation';
import { ChatInputPanel } from '../shared/ChatInputPanel';
import {
  SKETCH_APP_ICON,
  SKETCH_APP_ID,
  SKETCH_APP_NAME,
  SKETCH_WINDOW_NAME,
} from '../sketch/sketchConstants';
import { TextChatTimeline } from '../text/TextChatTimeline';
import { resolvePendingApprovalRequest, resolvePendingToolReason } from '../utils/toolReason';
import { ActivityStreamDialog } from './ActivityStreamDialog';
import { ChatAutopilotConfirmDialog } from './ChatAutopilotConfirmDialog';
import { ChatDeleteDialog } from './ChatDeleteDialog';
import { ChatReasoningDialogs } from './ChatReasoningDialogs';
import { ChatRenameDialog } from './ChatRenameDialog';
import { ChatSettingsDialogPortal } from './ChatSettingsDialogPortal';
import { ChatToolApprovalDialog } from './ChatToolApprovalDialog';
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
  TEXT_CHAT_SLOW_FILLER_VARIATIONS,
  buildPausedActionFromPendingExecution,
  createChatStreamEventOwnerId,
  ensureClientMessageId,
  ensureDate,
  forwardEventToAvatarOverlay,
  getConversationHistoryHydrationSignature,
  hasPersistedPendingApproval,
  isAuthErrorMessage,
  isConversationHistoryFullyHydrated,
  isExecuteToolsPendingExecution,
  isPendingApprovalExecution,
  logRecentChatDebug,
  normalizeConversationToolExecutions,
  queuedTodoRefreshCache,
  queuedTodoRefreshInflight,
  releaseApprovalRunStateIfInactive,
  resolveSessionIdForRef,
  serializeEvent,
  shouldSuppressSlowTextFillers,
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
  publishChatStreamEvent,
  useChatStreamEventSubscription,
} from './chatStreamEventBusStore';
import { resolveDesktopStreamPanePercent } from './publicStreamLayout';
import { resolveChatVoiceSessionScope } from './resolveChatVoiceSessionScope';
import {
  resolveChatDialogDeviceId,
  resolveSessionActionDeviceId,
} from './resolveSessionActionDeviceId';
import type {
  AttachmentPayload,
  ChatAgentSummary,
  ChatDialogProps,
  ChatDialogWorkspaceBrandingScope,
  StreamPreferences,
} from './types';
import { useAutoApproveHandler, useAutoApproveSync } from './useAutoApproveHandler';
import { useAvatarOverlay } from './useAvatarOverlay';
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
import { useChatTodo } from './useChatTodo';
import { useDialogState } from './useDialogState';
import { useLiveStreamEnvelopeEvents } from './useLiveStreamEnvelopeEvents';
import { useLiveStreamReconcilePoll } from './useLiveStreamReconcilePoll';
import { useLiveStreamUI } from './useLiveStreamUI';
import {
  getCompactPublicCollapsedStreams,
  getSessionFileActivityCollapsedStreams,
  getVisibleCollapsedStreams,
  isFreshPublicVisualStream,
  resolveCollapsedPreviewClickAction,
  resolveCollapsedPreviewExpansionTarget,
  shouldAllowPublicSidebarStreamPane,
  shouldOpenCollapsedPreviewHistory,
  shouldShowCollapsedStreamPreviews,
  shouldUseMobileFullscreenStreamLayout,
} from './useLiveStreamUIHelpers';
import { useLiveStreams } from './useLiveStreams';
import { useMessageStreamEvents } from './useMessageStreamEvents';
import { type ProviderErrorStreamEvent, useProviderErrorEvents } from './useProviderErrorEvents';
import { useProviderQuotaDialogSync } from './useProviderQuotaDialogSync';
import { useRejectReasonDialog } from './useRejectReasonDialog';
import { useRemoteUiBridgeEvents } from './useRemoteUiBridgeEvents';
import { useSessionActions } from './useSessionActions';
import { useSessionConfigSummary } from './useSessionConfigSummary';
import { useSessionEventProcessor } from './useSessionEventProcessor';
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

const EMPTY_AVAILABLE_TOOLS_BY_ID = new Map<string, MCPTool>();

const isElectronDesktopShell = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI);

const AUTO_APPROVE_TOUCH_ID_TTL_MS = 30000;
const INLINE_VOICE_MODE_ENABLED = true;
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

const normalizeNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const hasAssistantDisplayableContent = (message: {
  messageType?: string;
  metadata?: unknown;
  content?: unknown;
  tools?: unknown;
  toolCalls?: unknown;
  toolExecutions?: unknown;
}): boolean => {
  const extractTextFromContent = (content: unknown, depth = 0): string => {
    if (depth > 3 || content == null) {
      return '';
    }
    if (typeof content === 'string') {
      return content;
    }
    if (Array.isArray(content)) {
      return content.map(item => extractTextFromContent(item, depth + 1)).join('\n');
    }
    if (typeof content === 'object') {
      const record = content as Record<string, unknown>;
      if (typeof record.text === 'string') {
        return record.text;
      }
      if (typeof record.value === 'string') {
        return record.value;
      }
      if (typeof record.output_text === 'string') {
        return record.output_text;
      }
      if (typeof record.outputText === 'string') {
        return record.outputText;
      }
      if (typeof record.content === 'string' || Array.isArray(record.content)) {
        return extractTextFromContent(record.content, depth + 1);
      }
      if (Array.isArray(record.parts)) {
        return extractTextFromContent(record.parts, depth + 1);
      }
    }
    return '';
  };

  const hasStructuredToolContent = (content: unknown, depth = 0): boolean => {
    if (depth > 3 || content == null) {
      return false;
    }
    if (Array.isArray(content)) {
      return content.some(item => hasStructuredToolContent(item, depth + 1));
    }
    if (typeof content === 'object') {
      const record = content as Record<string, unknown>;
      const contentType = typeof record.type === 'string' ? record.type.trim().toLowerCase() : '';
      if (contentType.includes('tool') || contentType === 'function_call') {
        return true;
      }
      if (Array.isArray(record.tools) && record.tools.length > 0) {
        return true;
      }
      if (Array.isArray(record.toolCalls) && record.toolCalls.length > 0) {
        return true;
      }
      if (Array.isArray(record.toolExecutions) && record.toolExecutions.length > 0) {
        return true;
      }
      if (typeof record.content === 'string' || Array.isArray(record.content)) {
        return hasStructuredToolContent(record.content, depth + 1);
      }
      if (Array.isArray(record.parts)) {
        return hasStructuredToolContent(record.parts, depth + 1);
      }
    }
    return false;
  };

  const metadata =
    message.metadata && typeof message.metadata === 'object'
      ? (message.metadata as Record<string, unknown>)
      : null;
  const text = extractTextFromContent(message.content).trim();
  const hasToolPayload =
    (Array.isArray(message.tools) && message.tools.length > 0) ||
    (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) ||
    (Array.isArray(message.toolExecutions) && message.toolExecutions.length > 0) ||
    (Array.isArray(metadata?.tools) && metadata.tools.length > 0) ||
    (Array.isArray(metadata?.toolCalls) && metadata.toolCalls.length > 0) ||
    (Array.isArray(metadata?.toolExecutions) && metadata.toolExecutions.length > 0) ||
    hasStructuredToolContent(message.content);
  const metadataMessageType =
    typeof metadata?.messageType === 'string' ? metadata.messageType.trim().toLowerCase() : '';
  return (
    text.length > 0 ||
    hasToolPayload ||
    message.messageType === 'message' ||
    metadataMessageType === 'message' ||
    metadata?.fromRespondToUserTool === true
  );
};

const hasAnyAssistantMessage = (
  messages:
    | Array<{
        role?: string;
        hidden?: boolean;
        messageType?: string;
        content?: unknown;
        metadata?: unknown;
      }>
    | null
    | undefined
): boolean => {
  const assistantMessages = Array.isArray(messages)
    ? messages.filter(message => message?.role === 'assistant')
    : [];
  return assistantMessages.some(message => hasAssistantDisplayableContent(message));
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
  agentId,
  agentName,
}: {
  agentId: string;
  agentName: string;
}): SessionConversation {
  const timestamp = new Date();
  return {
    id: `pending-session-${agentId}`,
    agentId,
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

export const ChatDialog = memo(function ChatDialog(props: ChatDialogProps) {
  const {
    allowSessionActions = true,
    messagePlaceholder,
    isOpen,
    agentId,
    workspaceId = null,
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
    skipAutoOverlay = false,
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
  const remoteRouteWorkspaceId = useRemoteRouteStore(state => state.workspaceId);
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
    agentId,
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
    slowTextFillerText,
    setSlowTextFillerText,
    streamingBufferRef,
    streamingOutputRef,
    streamingThrottleRef,
    syntheticFillerTextRef,
    slowTextFillerPending,
    setSlowTextFillerPending,
    isSyntheticFillerOutput,
    clearSlowTextFillers,
    fillerTimerRef,
    fillerIntervalRef,
    fillerRotationIndexRef,
    FILLER_INITIAL_DELAY_MS,
    FILLER_ROTATION_INTERVAL_MS,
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
    queuedPendingCount,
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
      targetAgentId: string;
      sourceSessionId?: string | null;
    }) => {
      const { attachments, targetSessionId, targetAgentId, sourceSessionId } = params;
      if (!Array.isArray(attachments) || attachments.length === 0) {
        return;
      }

      const targetSession = normalizeNonEmptyString(targetSessionId);
      const targetAgent = normalizeNonEmptyString(targetAgentId);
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
            agentId: targetAgent,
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
  const activeSessionsMap = useSessionStreamingStore(state => state.activeSessions);
  const endedSessionsMap = useSessionStreamingStore(state => state.endedSessions);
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
  const sharedWorkspaceId = workspaceId ?? remoteRouteWorkspaceId;
  const { participants: sharedParticipants } = useAssignedStreamDevices({
    enabled: isOpen && Boolean(effectiveLiveMapSessionId),
    sessionId: effectiveLiveMapSessionId,
    agentId,
    workspaceId: sharedWorkspaceId,
    deviceId: effectiveRemoteDeviceId,
  });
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
  const storeActiveSession = storeSessionKey ? activeSessionsMap[storeSessionKey] : undefined;
  const pendingConversationSessionKey =
    typeof agentId === 'string' && agentId.trim().length > 0
      ? `pending-session-${agentId.trim()}`
      : null;
  const conversationSessionKey =
    sessionId ??
    currentSession?.id ??
    initialSession?.id ??
    forkSessionId ??
    pendingConversationSessionKey;
  const conversationFromStore = useSessionConversationStore(state =>
    conversationSessionKey
      ? effectiveRemoteDeviceId && sharedWorkspaceId
        ? selectScopedConversation(state.conversations, conversationSessionKey, {
            deviceId: effectiveRemoteDeviceId,
            workspaceId: sharedWorkspaceId,
            agentId,
          })
        : (state.conversations[conversationSessionKey] ?? null)
      : null
  );
  const storeActivityState = deriveSessionActivityState({
    ...storeActiveSession,
    status:
      storeSessionKey && endedSessionsMap[storeSessionKey] ? 'ended' : storeActiveSession?.status,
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
          effectiveRemoteDeviceId && sharedWorkspaceId
            ? scopedConversationKey(conversationSessionKey, {
                deviceId: effectiveRemoteDeviceId,
                workspaceId: sharedWorkspaceId,
                agentId,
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

    const authoritativeApproval = conversationFromStore.pausedAction;
    if (
      isNativeApprovalPausedAction(authoritativeApproval) &&
      authoritativeApproval.status === 'pending'
    ) {
      setPendingToolApproval(previous =>
        previous?.id === authoritativeApproval.id &&
        previous.status === authoritativeApproval.status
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
    setCurrentSession,
    setPendingToolApproval,
  ]);

  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ??
      sessionId ??
      currentSession?.id ??
      conversationFromStore?.id ??
      initialSession?.id ??
      storeSessionKey ??
      null;
    if (!targetSessionId) {
      return;
    }
    if (conversationFromStore?.id === targetSessionId && conversationHydratedAt > 0) {
      // An authoritative pausedAction snapshot has already reconciled this exact session. Do not
      // recreate an approval from older timeline records retained for display/history.
      return;
    }
    if (
      pendingToolApproval?.status === 'pending' &&
      pendingToolApproval.id &&
      !wasResolvedApproval(pendingToolApproval.id)
    ) {
      return;
    }

    const candidates = [
      ...(currentSession?.toolExecutions ?? []),
      ...(conversationFromStore?.toolExecutions ?? []),
      ...(initialSession?.toolExecutions ?? []),
    ];
    if (candidates.length === 0) {
      return;
    }
    const dedupedById = new Map<string, (typeof candidates)[number]>();
    const withoutId: typeof candidates = [];
    candidates.forEach(execution => {
      if (typeof execution.id === 'string' && execution.id.trim().length > 0) {
        dedupedById.set(execution.id.trim(), execution);
      } else {
        withoutId.push(execution);
      }
    });
    const pendingExecutions = [...dedupedById.values(), ...withoutId].filter(execution => {
      if (!isPendingApprovalExecution(execution)) {
        return false;
      }
      if (typeof execution.id === 'string' && execution.id.trim().length > 0) {
        return !wasResolvedApproval(execution.id.trim());
      }
      return true;
    });
    if (pendingExecutions.length === 0) {
      return;
    }
    const latestPendingExecution =
      [...pendingExecutions].reverse().find(isExecuteToolsPendingExecution) ??
      pendingExecutions[pendingExecutions.length - 1];
    const fallbackApproval = buildPausedActionFromPendingExecution({
      execution: latestPendingExecution,
      agentId:
        currentSession?.agentId ??
        conversationFromStore?.agentId ??
        initialSession?.agentId ??
        agentId ??
        'root-agent',
      sessionId:
        currentSession?.id ?? conversationFromStore?.id ?? initialSession?.id ?? targetSessionId,
    });
    if (
      fallbackApproval &&
      !wasResolvedApproval(fallbackApproval.id) &&
      (pendingToolApproval?.id !== fallbackApproval.id ||
        pendingToolApproval?.status !== fallbackApproval.status)
    ) {
      setPendingToolApproval(fallbackApproval);
    }
  }, [
    agentId,
    conversationFromStore,
    conversationHydratedAt,
    currentSession,
    initialSession,
    pendingToolApproval?.id,
    pendingToolApproval?.status,
    resolvedApprovalVersion,
    sessionId,
    sessionIdRef,
    setPendingToolApproval,
    storeSessionKey,
    wasResolvedApproval,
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
    return sessionEventsManager.subscribeToConnectionState((connectedSessionId, state) => {
      if (state !== 'connected') {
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
      if (!targetSessionId || connectedSessionId !== targetSessionId) {
        return;
      }
      // A renderer replacement loses its in-memory event cursor. Reconcile the durable session
      // snapshot whenever the replacement subscription binds; the conversation store merges by
      // stable backend/client IDs so replayed messages and tool executions remain exactly once.
      hydrateSessionRequestRef.current(targetSessionId);
    });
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
    const targetAgentId =
      currentSession?.agentId ??
      storeActiveSession?.agentId ??
      agentId ??
      sessionContextRef.current[storeSessionKey]?.agentId ??
      null;
    if (isRemoteScopedViewer) {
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
    if (targetAgentId && recoveryDue) {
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
        .forceReconnect(storeSessionKey, targetAgentId)
        .catch((error: unknown) => {
          console.warn('[ChatDialogController] Failed to reconnect stale session stream', {
            sessionId: storeSessionKey,
            targetAgentId,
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
    agentId,
    currentSession?.agentId,
    isConnectionDegraded,
    isRemoteScopedViewer,
    isSyntheticFillerOutput,
    liveStreamsRunning,
    markSessionActive,
    storeActiveSession?.agentId,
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
        if (!agentId) return null;
        return (
          state.agents.find(entry => entry.id === agentId) ??
          findManagedAgentByIdentity(state.agents, agentId) ??
          state.agents.find(entry => {
            const candidateSlug = (entry as { slug?: string }).slug;
            return typeof candidateSlug === 'string' && candidateSlug === agentId;
          }) ??
          null
        );
      },
      [agentId]
    )
  );
  const sessionAgentId = currentSession?.agentId ?? initialSession?.agentId ?? null;
  const sessionAgentFromStore = useAgentStore(
    useCallback(
      state => {
        if (!sessionAgentId) {
          return null;
        }
        return (
          state.agents.find(entry => entry.id === sessionAgentId) ??
          findManagedAgentByIdentity(state.agents, sessionAgentId) ??
          null
        );
      },
      [sessionAgentId]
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
  const workspaceBrandingScope = useMemo<ChatDialogWorkspaceBrandingScope>(() => {
    if (props.workspaceBrandingScope) {
      return props.workspaceBrandingScope;
    }

    const brandingAgent =
      resolvedApiAgent ??
      sessionAgentFromStore ??
      (currentSession?.agentId === agentId ? agentFromStore : null) ??
      null;
    if (!brandingAgent) {
      return { kind: 'default' };
    }

    const managedSource = resolveManagedAgentSource(brandingAgent as Agent);
    if (!managedSource?.workspaceId) {
      return { kind: 'default' };
    }

    return {
      kind: 'reference',
      workspaceId: managedSource.workspaceId,
      slug: managedSource.slug,
      companyId: managedSource.companyId,
      companyName: managedSource.companyName,
      companyLogoUrl: managedSource.companyLogoUrl,
    };
  }, [
    agentFromStore,
    agentId,
    currentSession?.agentId,
    props.workspaceBrandingScope,
    resolvedApiAgent,
    sessionAgentFromStore,
  ]);
  const workspaceThemeStyle = useWorkspaceThemeStyle(workspaceBrandingScope);
  const workspaceThemeActive = Boolean(workspaceThemeStyle);

  const resolvedAgent = useMemo<ChatAgentSummary | null>(
    () => toAgentSummary(resolvedApiAgent),
    [resolvedApiAgent]
  );
  const agent = resolvedAgent;
  const agentConfig = resolvedApiAgent;
  const resolvedAgentName = useMemo(() => {
    const name = agent?.name?.trim();
    if (name && name.length > 0) {
      return name;
    }
    const sessionName = currentSession?.agentName?.trim() || initialSession?.agentName?.trim();
    if (sessionName) {
      return sessionName;
    }
    return 'Assistant';
  }, [agent?.name, currentSession?.agentName, initialSession?.agentName]);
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

  const fillerPhrases = useMemo(() => {
    const configured = Array.isArray(resolvedApiAgent?.fillerPhrases)
      ? resolvedApiAgent.fillerPhrases
          .filter((value: unknown): value is string => typeof value === 'string')
          .map((value: string) => normalizeTextChatFillerPhrase(value))
          .filter((value: string) => value.length > 0)
      : [];

    const fallback = TEXT_CHAT_SLOW_FILLER_VARIATIONS.map((value: string) =>
      normalizeTextChatFillerPhrase(value)
    ).filter((value: string) => value.length > 0);
    return Array.from(new Set([...configured, ...fallback]));
  }, [resolvedApiAgent?.fillerPhrases]);

  const { applySnapshotsToLiveStreamStore, hydrateSessionLiveStreams, forceHydrateLiveStreams } =
    useLiveStreams({
      agentId,
      workspaceId,
      deviceId: effectiveRemoteDeviceId,
      currentSessionId: currentSession?.id ?? null,
      currentSessionAgentId: currentSession?.agentId ?? null,
      resolvedAgentId: resolvedAgent?.id ?? null,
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
    agentId,
    workspaceId,
    deviceId: effectiveRemoteDeviceId,
    sessionId,
    resolvedAgentId: resolvedAgent?.id,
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
    agentId,
    workspaceId,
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
    if (!isOpen || !isPublicLayout || windowed || typeof window === 'undefined') {
      return;
    }
    // An SSE connection can remain open after losing its final events. Reconcile
    // only the visible primary chat with durable history, without restarting the
    // provider or reconnecting every docked chat. Hydration is already single-flight.
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      const targetSessionId = sessionIdRef.current;
      if (targetSessionId) {
        hydrateSessionRequestRef.current(targetSessionId);
      }
    }, 30000);
    return () => window.clearInterval(timer);
  }, [isOpen, isPublicLayout, windowed]);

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

      const targetAgentId =
        currentSession?.agentId ??
        initialSession?.agentId ??
        storeActiveSession?.agentId ??
        sessionContextRef.current[targetSessionId]?.agentId ??
        agentId ??
        resolvedAgent?.id ??
        null;

      console.warn('[ChatDialogController] Recovering visible session after foreground event', {
        sessionId: targetSessionId,
        agentId: targetAgentId,
        reason,
      });
      void hydrateSession(targetSessionId, { force: true });
      if (targetAgentId) {
        void sessionEventsManager.forceReconnect(targetSessionId, targetAgentId).catch(error => {
          console.warn('[ChatDialogController] Failed visible session SSE recovery', {
            sessionId: targetSessionId,
            agentId: targetAgentId,
            reason,
            error,
          });
        });
        void hydrateSessionLiveStreams(targetAgentId, targetSessionId, { force: true });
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
    agentId,
    currentSession?.agentId,
    currentSession?.id,
    hydrateSession,
    hydrateSessionLiveStreams,
    initialSession?.agentId,
    initialSession?.id,
    isOpen,
    windowed,
    normalizedRouteSessionId,
    resolvedAgent?.id,
    sessionId,
    storeActiveSession?.agentId,
    storeSessionKey,
  ]);

  useEffect(() => {
    const normalizedChatProvider =
      normalizeProviderInput(currentSession?.sessionContext?.providerSettings?.chatProvider) ??
      normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ??
      null;
    const suppressSlowFillers = shouldSuppressSlowTextFillers({
      approvalStatus: pendingToolApproval?.status,
      sessionHasPendingApproval:
        storeActiveSession?.hasPendingApproval === true || sessionHasPersistedPendingApproval,
      chatProvider: normalizedChatProvider,
    });
    const shouldRunSlowFillers =
      !suppressSlowFillers && (effectiveLoading || slowTextFillerPending);

    const emitNextFiller = () => {
      if (!fillerPhrases.length) {
        return;
      }
      if (streamingBufferRef.current) {
        return;
      }
      const currentOutput = streamingOutputRef.current;
      const hasRealStreamingOutput =
        currentOutput.trim().length > 0 && !isSyntheticFillerOutput(currentOutput);
      if (hasRealStreamingOutput) {
        return;
      }

      const nextIndex = fillerRotationIndexRef.current % fillerPhrases.length;
      const nextFiller = fillerPhrases[nextIndex];
      fillerRotationIndexRef.current += 1;
      syntheticFillerTextRef.current = nextFiller;
      setSlowTextFillerText(nextFiller);
    };

    clearSlowTextFillers({ clearText: false });

    const voiceSession = sessionId ? useVoiceSessionStore.getState().sessions[sessionId] : null;
    const shouldSkipForVoiceServerLoop =
      voiceSession?.voiceServerLoopEnabled === true && voiceSession?.isVoiceMode === true;
    if (shouldSkipForVoiceServerLoop) {
      return;
    }

    const currentOutput = streamingOutputRef.current;
    const sessionAlreadyHasAssistantMessage = hasAnyAssistantMessage(
      currentSession?.messages as
        | Array<{
            role?: string;
            hidden?: boolean;
            messageType?: string;
            content?: unknown;
            metadata?: unknown;
          }>
        | undefined
    );
    const sessionAlreadyHasToolExecution = (currentSession?.toolExecutions?.length ?? 0) > 0;
    const sessionAlreadyHasAssistantThought = Array.isArray(currentSession?.messages)
      ? currentSession.messages.some(message => {
          if (!message || message.role !== 'assistant') {
            return false;
          }
          const metadata =
            message.metadata && typeof message.metadata === 'object'
              ? (message.metadata as Record<string, unknown>)
              : null;
          const metadataMessageType =
            typeof metadata?.messageType === 'string'
              ? metadata.messageType.trim().toLowerCase()
              : '';
          const messageType =
            typeof message.messageType === 'string' ? message.messageType.trim().toLowerCase() : '';
          return messageType === 'thought' || metadataMessageType === 'thought';
        })
      : false;

    if (
      sessionAlreadyHasAssistantMessage ||
      sessionAlreadyHasToolExecution ||
      sessionAlreadyHasAssistantThought
    ) {
      syntheticFillerTextRef.current = null;
      if (isSyntheticFillerOutput(currentOutput)) {
        setStreamingOutput('');
      }
      setSlowTextFillerText('');
      fillerRotationIndexRef.current = 0;
      return;
    }

    if (!shouldRunSlowFillers && isSyntheticFillerOutput(currentOutput)) {
      syntheticFillerTextRef.current = null;
      setStreamingOutput('');
      setSlowTextFillerText('');
      fillerRotationIndexRef.current = 0;
      return;
    }

    if (!fillerPhrases?.length) {
      return;
    }

    if (!shouldRunSlowFillers) {
      setSlowTextFillerText('');
      fillerRotationIndexRef.current = 0;
      return;
    }

    const hasRealStreamingOutput =
      currentOutput.trim().length > 0 && !isSyntheticFillerOutput(currentOutput);
    if (hasRealStreamingOutput || streamingBufferRef.current) {
      return;
    }

    const startRotating = () => {
      emitNextFiller();
      fillerIntervalRef.current = setInterval(() => {
        emitNextFiller();
      }, FILLER_ROTATION_INTERVAL_MS);
    };

    if (isSyntheticFillerOutput(currentOutput)) {
      fillerIntervalRef.current = setInterval(() => {
        emitNextFiller();
      }, FILLER_ROTATION_INTERVAL_MS);
    } else {
      fillerTimerRef.current = setTimeout(() => {
        startRotating();
      }, FILLER_INITIAL_DELAY_MS);
    }

    return () => {
      clearSlowTextFillers({ clearText: false });
    };
  }, [
    clearSlowTextFillers,
    currentSession?.id,
    currentSession?.sessionContext?.providerSettings?.chatProvider,
    effectiveLoading,
    fillerPhrases,
    isSyntheticFillerOutput,
    pendingToolApproval?.status,
    resolvedAgent?.providerSettings?.chatProvider,
    sessionId,
    sessionHasPersistedPendingApproval,
    slowTextFillerPending,
    storeActiveSession?.hasPendingApproval,
  ]);

  useEffect(() => {
    const targetSessionId = currentSession?.id ?? sessionId ?? initialSession?.id ?? null;
    const targetAgentId = agentId ?? currentSession?.agentId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId || !targetAgentId) {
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
        void hydrateSessionLiveStreams(targetAgentId, targetSessionId, { force: true });
      }
    };

    maybeHydrate();
    // SSE is the steady-state source of live-stream updates. Full snapshot hydration is
    // only a recovery mechanism while that subscription is degraded or disconnected.
    if (activeSessionsConnectionState === 'connected') {
      return;
    }
    const interval = window.setInterval(maybeHydrate, 15_000);

    return () => {
      window.clearInterval(interval);
    };
  }, [
    activeSessionsConnectionState,
    agentId,
    currentSession?.agentId,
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
    if (!normalizedForkSessionId || !agentId) {
      return;
    }
    void hydrateSessionLiveStreams(agentId, normalizedForkSessionId, { force: false });
  }, [forkSessionId, agentId, hydrateSessionLiveStreams, normalizeSessionId]);

  useEffect(() => {
    const normalizedSessionId = normalizeSessionId(sessionId);
    const normalizedForkSessionId = normalizeSessionId(forkSessionId);
    if (!normalizedSessionId || !agentId || normalizedForkSessionId === normalizedSessionId) {
      return;
    }
    void hydrateSessionLiveStreams(agentId, normalizedSessionId, { force: false });
  }, [sessionId, agentId, forkSessionId, hydrateSessionLiveStreams, normalizeSessionId]);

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

  const streamEventOwnerIdRef = useRef<string>(createChatStreamEventOwnerId());
  const isOwnedStreamEnvelope = useCallback(
    (ownerId: string | null): boolean => ownerId === streamEventOwnerIdRef.current,
    []
  );
  const processStreamEvent = useCallback(
    (event: StreamEvent, context: { sessionId: string; markAsActive?: boolean }) => {
      const trackedSessionId = context.sessionId;
      if (!trackedSessionId) {
        return;
      }
      publishChatStreamEvent(trackedSessionId, event, streamEventOwnerIdRef.current);
    },
    []
  );
  const processStreamEventRef = useRef(processStreamEvent);
  useEffect(() => {
    processStreamEventRef.current = processStreamEvent;
  }, [processStreamEvent]);

  const activeHistorySessionId = sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
  const activeHistoryState = activeHistorySessionId
    ? historyPaginationBySession[activeHistorySessionId]
    : undefined;
  const isStreamingOutputSyntheticFiller = isSyntheticFillerOutput(streamingOutput);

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
    agentId,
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
  useLiveStreamReconcilePoll({
    isOpen,
    sessionId,
    currentSession,
    storeSessionKey,
    storeSessionEnded,
    storeSessionStopped,
    agentId,
    resolvedAgentId: agent?.id,
    sseConnectionState: activeSessionsConnectionState,
    hydrateSessionLiveStreams,
  });
  useSessionEventProcessor({
    sessionId,
    deviceId: effectiveRemoteDeviceId,
    workspaceId,
    currentSession,
    storeSessionKey,
    agentId,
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
  });
  const { liveStreams, orderedStreams, visualStreams, desktopStream } =
    useChatDialogLiveStreamsView({
      liveStreamMap,
      sessionId,
      handoffStreamSessionId: publicStreamOnlySessionId,
      currentSession,
      agentId,
      workspaceId,
      isPublicLayout,
      storeActiveSession,
      storeSessionEnded,
      storeSessionStopped,
      applySnapshotsToLiveStreamStore,
      sessionContextRef,
    });
  const { refreshQueuedMessages } = useChatTodo({
    agentId,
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
    workspaceId,
    agentId,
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
  const { appendFinalAssistantMessage, handleSessionTerminalEvent } = useSessionTerminationEvents({
    agentId,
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
    clearSlowTextFillers,
    sessionEventsRef,
    sessionContextRef,
    rebuildConversationFromEvents,
  });
  const { handleLiveStreamEnvelopeEvent } = useLiveStreamEnvelopeEvents({
    agentId,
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
    agentId,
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
    appendFinalAssistantMessage,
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
      if (!isOwnedStreamEnvelope(envelope.ownerId)) {
        return;
      }
      const trackedSessionId = envelope.sessionId;
      if (!trackedSessionId) {
        return;
      }
      const { event, normalizedEventType } = envelope;

      recordServerTiming(event, trackedSessionId);
      forwardEventToAvatarOverlay(trackedSessionId, normalizedEventType, event);
      requestRemoteLiveActivityHydration(trackedSessionId, normalizedEventType);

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

      handleRemoteUiBridgeEvent(event, trackedSessionId);
    },
    [
      forwardEventToAvatarOverlay,
      handleLiveStreamEnvelopeEvent,
      handleMessageStreamEvent,
      handleProviderErrorEvent,
      handleRemoteUiBridgeEvent,
      handleSessionPreludeEvent,
      handleSessionTerminalEvent,
      handleToolStateEvent,
      handleToolTimelineEvent,
      isOwnedStreamEnvelope,
      recordServerTiming,
      requestRemoteLiveActivityHydration,
    ]
  );
  useChatStreamEventSubscription(handlePublishedStreamEvent);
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
    conversationScope:
      effectiveRemoteDeviceId && sharedWorkspaceId
        ? { deviceId: effectiveRemoteDeviceId, workspaceId: sharedWorkspaceId, agentId }
        : undefined,
    resolvedAgent: agent,
    deviceId: effectiveRemoteDeviceId,
    agentId,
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
    endedSessionsMap,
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
      effectiveRemoteDeviceId && sharedWorkspaceId && currentSession?.agentId
        ? {
            deviceId: effectiveRemoteDeviceId,
            workspaceId: sharedWorkspaceId,
            agentId: currentSession.agentId,
          }
        : undefined,
    biometricToolApprovalEnabled,
    pendingToolApproval,
    setPendingToolApproval,
    setApprovingToolId,
    setRejectingToolId,
    currentSessionId: currentSession?.id ?? null,
    currentSessionAgentId: currentSession?.agentId ?? null,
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
  const [userMessageSentCounter, setUserMessageSentCounter] = useState(0);
  const onQueuedUserMessage = useCallback(() => setUserMessageSentCounter(prev => prev + 1), []);
  const {
    handleSendMessage,
    sendTextMessage,
    sendVoiceMessage,
    handleQueueMessage,
    handleQueuePendingMessage,
  } = useChatInputActions({
    agentId,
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
    agentId,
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
  const canSend = canSendChatMessage({
    loading,
    queueing,
    awaitingUserMessage,
    wasManuallyStoppedSession,
  });
  const hasOlderHistory = Boolean(
    activeHistoryState?.hasOlderMessages || activeHistoryState?.hasOlderToolExecutions
  );
  const loadingOlderHistory = activeHistoryState?.loadingOlder === true;
  const hasBlockingPendingApproval =
    !wasManuallyStoppedSession &&
    (pendingToolApprovalActive ||
      chatSessionPendingApprovalActive ||
      sessionHasPersistedPendingApproval);
  const rawTimelineStreamingTextCandidate =
    streamingOutput && streamingOutput.length > 0 ? streamingOutput : slowTextFillerText;
  const rawTimelineStreamingText =
    hasBlockingPendingApproval && isSyntheticFillerOutput(rawTimelineStreamingTextCandidate)
      ? ''
      : rawTimelineStreamingTextCandidate;
  const rawTimelineStreamingTextIsSyntheticFiller =
    rawTimelineStreamingText.length === 0
      ? false
      : hasBlockingPendingApproval && isSyntheticFillerOutput(rawTimelineStreamingText)
        ? false
        : (!streamingOutput || streamingOutput.length === 0) && slowTextFillerText.length > 0
          ? true
          : isStreamingOutputSyntheticFiller;
  const getStreamFromStore = useLiveStreamStore(state => state.getStream);

  const [requestedVoiceMode, setRequestedVoiceMode] = useState(
    () => CHAT_VOICE_MODE_ENABLED && mode === 'voice'
  );
  const isVoiceMode = CHAT_VOICE_MODE_ENABLED && requestedVoiceMode;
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
  const systemVisionProvider = useProviderSettingsStore(state => state.visionProvider);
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
      const message: SessionMessage = {
        clientMessageId,
        role: 'user',
        content: trimmed,
        timestamp: new Date(),
        status: 'queued',
        metadata: {
          source: 'local_optimistic_text_send',
        },
      };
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
  const { data: persistedTaskMetadata } = usePersistedTaskMetadata({
    taskId: linkedTaskId,
    sessionId: sessionTitleSource?.id ?? sessionId,
    agentId,
    workspaceId: workspaceId ?? remoteRouteWorkspaceId,
    deviceId: effectiveRemoteDeviceId,
  });
  const persistedTaskTitle = persistedTaskMetadata?.title ?? '';
  const { openProject, pending: projectPending } = useTaskProjectChat({
    project: persistedTaskMetadata?.project,
    deviceId: effectiveRemoteDeviceId,
    workspaceId: workspaceId ?? remoteRouteWorkspaceId,
    agentId,
  });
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
      (agentId ? `agent:${agentId}` : null),
    [currentSession?.id, initialSession?.id, sessionId, agentId]
  );
  const updateSettingsSession = useChatSettingsStore(state => state.updateSession);
  const storedShowHiddenMessages = useChatSettingsStore(state =>
    settingsSessionId ? (state.sessions[settingsSessionId]?.showHiddenMessages ?? false) : false
  );
  const showHiddenMessages = props.showHiddenMessagesOverride ?? storedShowHiddenMessages;
  const reasoningDialogSessionKey =
    sessionId ?? currentSession?.id ?? initialSession?.id ?? `pending-session-${agentId}`;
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
    agentId,
    deviceId: effectiveRemoteDeviceId,
    workspaceId: sharedWorkspaceId,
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
  const overlayOpenStreamRef = useRef<(targetSessionId: string, streamId: string) => void>(
    () => {}
  );
  const overlayToolActionRef = useRef<
    (data: {
      sessionId: string | null;
      agentId: string;
      action: 'approve' | 'reject';
      toolExecutionId: string;
      reason?: string;
    }) => void
  >(() => {});
  const handleOverlayOpenStream = useCallback(
    (targetSessionId: string | null, streamId: string) => {
      const resolvedSessionId = targetSessionId ?? sessionIdRef.current ?? sessionId ?? null;
      if (!resolvedSessionId) {
        return;
      }
      overlayOpenStreamRef.current(resolvedSessionId, streamId);
    },
    [sessionId]
  );
  const handleOverlayToolAction = useCallback(
    (data: {
      sessionId: string | null;
      agentId: string;
      action: 'approve' | 'reject';
      toolExecutionId: string;
      reason?: string;
    }) => {
      overlayToolActionRef.current(data);
    },
    []
  );

  const { hasElectronOverlay, avatarOverlayActive, openOverlay } = useAvatarOverlay({
    windowed,
    isOpen,
    skipAutoOverlay: skipAutoOverlay || INLINE_VOICE_MODE_ENABLED,
    sessionId,
    agentId,
    mode,
    agent,
    agentConfig,
    examplePhrases,
    resolvedAgentName,
    resolvedWakeWords,
    initialSession,
    onOpenStream: handleOverlayOpenStream,
    onToolAction: handleOverlayToolAction,
  });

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
      terminalProfile: fetchedProfiles.terminalProfile,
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
  const voiceServiceActiveAgentId = useVoiceServiceStore(state => state.activeAgentId);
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
      activeVoiceAgentId: voiceServiceActiveAgentId,
      agentId,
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
    voiceServiceActiveAgentId,
    agentId,
  ]);

  const hasRemoteChatSessionContext = Boolean(
    typeof window !== 'undefined' &&
    /\/devices\/[^/]+\/workspaces\/[^/]+\/(?:chats\/[^/?#]+|desktop|terminal|files)(?:[/?#]|$)/.test(
      window.location.pathname
    ) &&
    (sessionIdForStreams ?? currentSession?.id ?? initialSession?.id ?? sessionId)
  );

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
    return `pending-session-${agentId}`;
  }, [
    agentId,
    currentSession?.id,
    initialSession?.id,
    normalizeChatSessionId,
    sessionIdForStreams,
  ]);

  const analyticsSessionId = useMemo(
    () => sessionIdForStreams ?? currentSession?.id ?? sessionId ?? initialSession?.id ?? null,
    [currentSession?.id, initialSession?.id, sessionId, sessionIdForStreams]
  );
  const analyticsAgentId = useMemo(
    () => currentSession?.agentId ?? initialSession?.agentId ?? agentId ?? null,
    [currentSession?.agentId, initialSession?.agentId, agentId]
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
        agent_id: analyticsAgentId ?? undefined,
        session_id: analyticsSessionId ?? undefined,
        ...params,
      });
    },
    [analyticsAgentId, analyticsChatMode, analyticsSessionId, analyticsSurface]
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
      ENABLE_VOICE_SERVER_LOOP ||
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
    visiblePendingApproval,
    setShowAvatarApprovalDialog,
    dismissApproval,
    clearDismissedApproval,
    clearStickyApproval,
    approvalLoadingState,
    shouldShowApprovalDialog,
    approvalRequestText,
    approvalMockExecution,
    approvalPreview,
    suppressPendingApproval,
    handleAvatarApproveTool,
    handleAvatarViewApprovalDetails,
  } = useToolApprovalUI({
    pendingToolApproval,
    approvingToolId,
    rejectingToolId,
    isVoiceMode,
    autoApproveTools,
    avatarOverlayActive,
    liveStreams,
    sessionIdForStreams,
    approvalOwnerSessionId:
      normalizeChatSessionId(storeSessionKey) ??
      normalizeChatSessionId(currentSession?.id) ??
      normalizeChatSessionId(sessionId) ??
      normalizeChatSessionId(initialSession?.id),
    currentSessionToolExecutions: currentSession?.toolExecutions ?? [],
    initialSessionToolExecutions: initialSession?.toolExecutions ?? [],
    getStreamFromStore,
    handleApproveTool,
    onApprovalDialogShown: approval => {
      trackChatInteraction('chat_tool_approval_shown', {
        approval_id: approval.id,
        tool_name: approval.tool?.name ?? approval.tool?.presentation?.resolvedToolId ?? undefined,
      });
    },
  });
  const shouldVoiceShowLoading = loading && effectivePendingApproval?.status !== 'pending';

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

  useEffect(() => {
    overlayToolActionRef.current = data => {
      if (data.action === 'approve') {
        const approval =
          effectivePendingApproval?.id === data.toolExecutionId ? effectivePendingApproval : null;
        if (approval) {
          void handleApproveTool(data.toolExecutionId, {
            silent: true,
            pendingApproval: approval,
          });
          return;
        }
        void handleApproveTool(data.toolExecutionId, { silent: true });
        return;
      }
      void requestToolRejection(data.toolExecutionId, { initialReason: data.reason });
    };
  }, [effectivePendingApproval, handleApproveTool, requestToolRejection]);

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
    agentId,
    updateLocalSessionContext,
  });

  useEffect(() => {
    setShareUserActionsWithAgent(true);
  }, [currentSession?.id]);
  const [voiceTranscription, setVoiceTranscription] = useState<string | null>(null);
  const [lastUserMessage, setLastUserMessage] = useState<string | null>(null);
  const [isWakeWordListening, setIsWakeWordListening] = useState(false);
  const [greetingTrigger, setGreetingTrigger] = useState(0);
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
          effectiveRemoteDeviceId && sharedWorkspaceId
            ? { deviceId: effectiveRemoteDeviceId, workspaceId: sharedWorkspaceId, agentId }
            : undefined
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
        agentId,
        deviceId: effectiveRemoteDeviceId,
        workspaceId: sharedWorkspaceId,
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

  const voiceServerLoopEnabled = isElectronDesktopContext() && ENABLE_VOICE_SERVER_LOOP;

  const {
    recordingState,
    speakText: speakOAuthText,
    audioLevel: micAudioLevel,
    startRecording,
    stopRecording,
    setIdle,
    error: voiceError,
    speakerSegments,
    lastSpeakingDurationMs, // Duration of last speech segment for message display timing
    isWebSocketConnected,
    isWebSocketTTSPlaying, // TTS streaming via WebSocket (separate from file-based TTS)
    connectWebSocket,
    disconnectWebSocket,
    sendTextMessage: sendTextMessageViaWs, // Send text through voice websocket for TTS
  } = useOAuthRealtimeVoice({
    sessionId: sessionIdForStreams ?? '',
    agentId, // Required prop - validation is done before starting voice mode
    agentName: resolvedAgentName, // For intent classification context
    ttsVoiceOverride: agent?.providerSettings?.ttsVoice ?? null,
    ttsSpeedOverride: agent?.providerSettings?.ttsSpeed ?? null,
    deviceId: selectedAudioDeviceId, // User-selected microphone
    debug: false,
    disabled: false,
    isTTSPlaying, // Pause audio capture while TTS is playing to avoid echo
    serverLoop: voiceServerLoopEnabled,
    wakeWords: resolvedWakeWords, // Prefer prop (from overlay init) over agent config
    summonedViaWakeWord,
    onRealtimeTranscript: text => {
      setVoiceTranscription(text.trim() || null);
    },
    onRealtimeTurn: text => {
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
            agentId,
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
          agentId?: string;
          event?: LiveStream | null;
        };
        const liveEvent = envelope.event;
        if (liveEvent) {
          const targetSessionId =
            typeof envelope.sessionId === 'string' && envelope.sessionId.trim().length > 0
              ? envelope.sessionId.trim()
              : activeVoiceSessionId;
          const targetAgentId =
            typeof envelope.agentId === 'string' && envelope.agentId.trim().length > 0
              ? envelope.agentId.trim()
              : agentId;
          if (targetSessionId) {
            useLiveStreamStore.getState().ingestEvent(targetSessionId, liveEvent, targetAgentId);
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
            agentId,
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
            agentId,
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
            agentId,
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
            agentId,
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
              agentId,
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
                  effectiveRemoteDeviceId && sharedWorkspaceId
                    ? { deviceId: effectiveRemoteDeviceId, workspaceId: sharedWorkspaceId, agentId }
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
              agentId,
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
              agentId,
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
          const eventAgentId = (event as { agentId?: string }).agentId ?? agentId;
          markSessionActive(trimmed, {
            agentId: eventAgentId,
            agentName: resolvedAgentName || eventAgentId,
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
              agentId,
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
            effectiveRemoteDeviceId && sharedWorkspaceId
              ? { deviceId: effectiveRemoteDeviceId, workspaceId: sharedWorkspaceId, agentId }
              : undefined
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
  const shouldSyncTTSState = windowed || !avatarOverlayActive;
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
    setTextTimelineExamplePhrases,
    setTextTimelinePendingApprovalOverride,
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
      recordingState === 'connecting'
        ? 'recording'
        : recordingState === 'error'
          ? 'idle'
          : (recordingState as 'idle' | 'recording' | 'processing');
    setVoiceRecordingState(voiceStoreSessionId, mappedState);
  }, [voiceStoreSessionId, recordingState, setVoiceRecordingState]);

  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setMicAudioLevel(voiceStoreSessionId, micAudioLevel);
  }, [voiceStoreSessionId, micAudioLevel, setMicAudioLevel]);

  useEffect(() => {
    if (!voiceStoreSessionId || !shouldSyncTTSState) return;
    setTTSPlaying(voiceStoreSessionId, effectiveTTSPlaying);
  }, [voiceStoreSessionId, effectiveTTSPlaying, setTTSPlaying, shouldSyncTTSState]);

  useEffect(() => {
    if (!voiceStoreSessionId || !shouldSyncTTSState) return;
    setTTSAudioLevel(voiceStoreSessionId, ttsAudioLevel);
  }, [voiceStoreSessionId, ttsAudioLevel, setTTSAudioLevel, shouldSyncTTSState]);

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
    if (!visiblePendingApproval && !storeApproval) {
      return;
    }
    if (
      visiblePendingApproval &&
      storeApproval &&
      visiblePendingApproval.id === storeApproval.id &&
      visiblePendingApproval.status === storeApproval.status &&
      visiblePendingApproval.type === storeApproval.type
    ) {
      return;
    }
    setPendingApproval(approvalSessionId, visiblePendingApproval ?? null);
  }, [
    effectivePendingApproval?.sessionId,
    sessionIdForStreams,
    setPendingApproval,
    visiblePendingApproval,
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
        agentId,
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
          if (existing.clientMessageId && existing.clientMessageId === message.clientMessageId) {
            return true;
          }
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
    agentId,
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
        return !confirmedMessages.has(normalizeLocalUserMessageContent(entry.message.content));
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
    scope: `${agentId}:${sessionIdForStreams ?? ''}`,
    messages: sessionForTimeline.messages ?? [],
    tools: sessionForTimeline.toolExecutions ?? [],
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
    const launchAgentId =
      typeof agentId === 'string' && agentId.trim().length > 0 ? agentId.trim() : null;
    if (!launchAgentId) {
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
    agentId,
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
    () => hasAnyAssistantMessage(sessionForTimeline.messages),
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
    setTextTimelineExamplePhrases(voiceStoreSessionId, []);
  }, [voiceStoreSessionId, setTextTimelineExamplePhrases]);
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setTextTimelinePendingApprovalOverride(voiceStoreSessionId, visiblePendingApproval ?? null);
  }, [voiceStoreSessionId, visiblePendingApproval, setTextTimelinePendingApprovalOverride]);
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
  const textTimelineApprovalDialogOpenRequestNonce = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.textTimelineApprovalDialogOpenRequestNonce ?? 0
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
  const lastHandledApprovalDialogOpenRequestRef = useRef(0);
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
          effectiveRemoteDeviceId && sharedWorkspaceId
            ? { deviceId: effectiveRemoteDeviceId, workspaceId: sharedWorkspaceId, agentId }
            : undefined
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
    if (!approvalDialogSessionId) {
      lastHandledApprovalDialogOpenRequestRef.current = 0;
      return;
    }
    if (
      textTimelineApprovalDialogOpenRequestNonce <= lastHandledApprovalDialogOpenRequestRef.current
    ) {
      return;
    }
    lastHandledApprovalDialogOpenRequestRef.current = textTimelineApprovalDialogOpenRequestNonce;
    if (!effectivePendingApproval) {
      return;
    }
    clearDismissedApproval();
    setShowAvatarApprovalDialog(true);
  }, [
    approvalDialogSessionId,
    textTimelineApprovalDialogOpenRequestNonce,
    effectivePendingApproval,
    clearDismissedApproval,
    setShowAvatarApprovalDialog,
  ]);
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
        scope:
          effectiveRemoteDeviceId && sharedWorkspaceId
            ? { deviceId: effectiveRemoteDeviceId, workspaceId: sharedWorkspaceId, agentId }
            : undefined,
        kind,
        updatedAt: updatedAt ?? Date.now(),
      });
    },
    [
      setLastDialogContent,
      updateLocalSessionContext,
      effectiveRemoteDeviceId,
      sharedWorkspaceId,
      agentId,
    ]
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

  const layoutAgentId =
    typeof agentId === 'string' && agentId.trim().length > 0
      ? agentId.trim()
      : typeof currentSession?.agentId === 'string' && currentSession.agentId.trim().length > 0
        ? currentSession.agentId.trim()
        : agentId;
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
    if (!targetSessionId || !agentId) {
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
      .updateVoiceMode(agentId, targetSessionId, isVoiceMode)
      .catch((error: unknown) => {
        console.warn('⚠️ [ChatDialog] Error persisting voice mode:', error);
      });
  }, [isVoiceMode, agentId, currentSession?.id, sessionId]);

  useEffect(() => {
    // Let an external Speak request settle before reporting local mode back to
    // the route; otherwise the reused text dialog cancels that voice request.
    if (voiceModePropChanged) return;
    onModeChange?.(isVoiceMode ? 'voice' : 'text');
  }, [isVoiceMode, onModeChange, voiceModePropChanged]);

  const prevVoiceModeSessionRef = useRef<string | null>(null);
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
      } else if (sessionVoiceMode === true) {
        setIsVoiceMode(true);
      } else if (sessionVoiceMode === false) {
        setIsVoiceMode(false);
      }
    }

    prevVoiceModeSessionRef.current = activeSessionId;
  }, [currentSession?.id, currentSession?.sessionContext?.voiceMode, mode]);

  const prevIsAvatarModeRef = useRef(false);
  const isRemoteChat = runtimeAPI.isRemote();
  useEffect(() => {
    // A browser call needs its hydrated chat scope before microphone capture starts.
    if (!isElectronDesktopContext() && isVoiceMode && (!sessionIdForStreams || !agentId)) {
      return;
    }
    const wasAvatarMode = prevIsAvatarModeRef.current;
    prevIsAvatarModeRef.current = isVoiceMode;
    const isEnteringAvatarMode = !wasAvatarMode && isVoiceMode;
    const isLeavingAvatarMode = wasAvatarMode && !isVoiceMode;

    if (isEnteringAvatarMode) {
      if (!isElectronDesktopContext()) {
        void startRecording().catch(error => {
          console.warn(
            '[Browser voice] Start failed',
            JSON.stringify({
              name: error instanceof Error ? error.name : 'UnknownError',
              status: typeof error?.status === 'number' ? error.status : undefined,
              message: error instanceof Error ? error.message : undefined,
            })
          );
          showError(
            error?.name === 'NotAllowedError'
              ? 'Microphone permission is required for Voice.'
              : error instanceof Error && error.message.trim()
                ? error.message
                : 'Unable to start voice. Please try again.'
          );
          setIsVoiceMode(false);
        });
      } else if (windowed && recordingState === 'idle' && mode !== 'voice') {
        startRecording().catch(() => {
          setIsVoiceMode(false);
        });
        const overlayAPI = (
          window as {
            avatarOverlayAPI?: {
              updateMode?: (mode: 'voice' | 'text') => Promise<{ success: boolean }>;
            };
          }
        ).avatarOverlayAPI;
        overlayAPI?.updateMode?.('voice');
      } else if (windowed && mode === 'voice') {
        const overlayAPI = (
          window as {
            avatarOverlayAPI?: {
              updateMode?: (mode: 'voice' | 'text') => Promise<{ success: boolean }>;
            };
          }
        ).avatarOverlayAPI;
        overlayAPI?.updateMode?.('voice');
      } else if (isRemoteChat && recordingState === 'idle') {
        if (!isWebSocketConnected) {
          void connectWebSocket();
        }
      } else if (!isWebSocketConnected) {
        void connectWebSocket();
      }
    } else if (isLeavingAvatarMode) {
      if (!isElectronDesktopContext() || isWebSocketConnected) {
        disconnectWebSocket();
      }
      if (windowed) {
        const overlayAPI = (
          window as {
            avatarOverlayAPI?: {
              updateMode?: (mode: 'voice' | 'text') => Promise<{ success: boolean }>;
            };
          }
        ).avatarOverlayAPI;
        overlayAPI?.updateMode?.('text');
      }
      void reconnectSession();
    }
  }, [
    isVoiceMode,
    recordingState,
    startRecording,
    windowed,
    isWebSocketConnected,
    connectWebSocket,
    disconnectWebSocket,
    reconnectSession,
    isRemoteChat,
    sessionIdForStreams,
    agentId,
    setIsVoiceMode,
    showError,
  ]);

  useEffect(() => {
    if (!windowed) return; // Only applies to overlay windows

    const api = (
      window as {
        avatarOverlayAPI?: {
          onFocusChange?: (cb: (focused: boolean) => void) => () => void;
        };
      }
    ).avatarOverlayAPI;

    if (!api?.onFocusChange) return;

    const unsubscribe = api.onFocusChange((focused: boolean) => {
      if (!isVoiceMode) return; // Only manage voice when in avatar mode

      if (focused) {
        setGreetingTrigger(prev => prev + 1);
        if (!isWebSocketConnected && recordingState === 'idle') {
          startRecording().catch(console.error);
        }
      } else {
        if (isWebSocketConnected || recordingState !== 'idle') {
          stopRecording();
          disconnectWebSocket();
        }
      }
    });

    return unsubscribe;
  }, [
    windowed,
    isVoiceMode,
    isWebSocketConnected,
    recordingState,
    startRecording,
    stopRecording,
    disconnectWebSocket,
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
    agentId: layoutAgentId,
    workspaceId,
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
  useEffect(() => {
    overlayOpenStreamRef.current = handleOpenLiveStream;
  }, [handleOpenLiveStream]);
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
    resolvedStream: resolvedLivePublicPaneStream,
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
  const [expandedLiveStreamTarget, setExpandedLiveStreamTarget] = useState<HTMLDivElement | null>(
    null
  );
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

    forceHydrateLiveStreams?.(autostartSessionId, agentId ?? null);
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
    agentId,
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
    sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? agentId ?? 'pending-session';
  const getPendingAttachments = useAttachmentStore(state => state.getPendingAttachments);
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);
  const readAttachmentAsBase64 = useAttachmentStore(state => state.readAttachmentAsBase64);

  const sessionConfigSummary = useSessionConfigSummary({
    currentSession,
    agent,
    agentId,
    sessionId,
    systemChatProvider,
    systemVisionProvider,
  });

  useEffect(() => {
    if (!sessionIdForStreams) return;
    setSessionMetadata(sessionIdForStreams, agentId, resolvedAgentName ?? null);
  }, [sessionIdForStreams, agentId, resolvedAgentName, setSessionMetadata]);

  const handleFollowUpSuggestionClick = useCallback(
    (suggestion: string) => {
      const normalizedSuggestion = suggestion.trim();
      if (normalizedSuggestion.length > 0) {
        trackChatInteraction('chat_follow_up_suggestion_selected', {
          suggestion_length: normalizedSuggestion.length,
        });
      }
      if (isVoiceMode && normalizedSuggestion) {
        showTransientLastUserMessage(normalizedSuggestion);
      }
      handleExamplePhraseClick(suggestion);
    },
    [handleExamplePhraseClick, isVoiceMode, showTransientLastUserMessage, trackChatInteraction]
  );

  useEffect(() => {
    if (avatarOverlayActive && !windowed) return;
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
    avatarOverlayActive,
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
      const pendingAttachments = getPendingAttachments(ensuredSessionId);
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
        clearPendingAttachment(ensuredSessionId);
        return;
      }
      if (isVoiceMode) {
        await sendVoiceMessage(trimmed, { attachments: summonAttachments });
        clearPendingAttachment(ensuredSessionId);
        return;
      }
      await sendTextMessage(trimmed, {
        attachments: summonAttachments,
        clearMatchingDraft: true,
      });
      clearPendingAttachment(ensuredSessionId);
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
    readAttachmentAsBase64,
    clearPendingAttachment,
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
      currentSession: currentSession ?? null,
      agentId,
      sessionId,
      sessionProfileIds,
      refreshQueuedMessages,
      abortStreaming,
      showError,
      trackChatInteraction,
      settingsSessionId,
      updateSettingsSession,
    });

  const { handleAutoApproveChange, handleApproveAllTools: handleAvatarApproveAllTools } =
    useAutoApproveHandler({
      agentId,
      sessionId: currentSession?.id ?? null,
      fallbackSessionId: sessionId ?? null,
      autoApproveTools,
      setAutoApproveTools,
      autoApproveOverrideRef,
      pendingToolApproval,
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

  const handleSend = useCallback(
    async (messageOverride?: string) => {
      const trimmedMessage = (messageOverride ?? message).trim();
      const pendingAttachments = getPendingAttachments(attachmentSessionId);
      const hasPendingAttachments = pendingAttachments.length > 0;
      const pendingApproval = visiblePendingApproval ?? effectivePendingApproval ?? null;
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

      const existingSessionId = sessionIdForStreams ?? currentSession?.id ?? sessionId;
      if (
        existingSessionId &&
        (runtimeAPI.hasScopedRemoteContext() || runtimeAPI.isSharedRemoteContext()) &&
        !resolveSessionActionDeviceId(
          useSessionConversationStore
            .getState()
            .getConversation(
              existingSessionId,
              effectiveRemoteDeviceId && sharedWorkspaceId
                ? { deviceId: effectiveRemoteDeviceId, workspaceId: sharedWorkspaceId, agentId }
                : undefined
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
        clearPendingAttachment(attachmentSessionId);
        const rejected = await handleRejectTool(pendingApproval.id, undefined, pendingApproval);
        if (rejected) {
          clearStickyApproval();
          suppressPendingApproval(pendingApproval.id);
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
                  agentId,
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

      let attachmentPayloads: AttachmentPayload[] = [];
      setLocalSendPending(true);
      try {
        attachmentPayloads = await prepareChatSend(trimmedMessage, setMessage, () =>
          hasPendingAttachments ? buildAttachmentPayloads(pendingAttachments) : Promise.resolve([])
        );
      } catch (error) {
        setLocalSendPending(false);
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
      clearPendingAttachment(attachmentSessionId);
      const restoreAttachmentsAfterFailedSend = () => {
        if (pendingAttachments.length === 0) return;
        const attachmentStore = useAttachmentStore.getState();
        if (attachmentStore.getPendingAttachments(attachmentSessionId).length > 0) return;
        attachmentStore.addPendingAttachments(
          attachmentSessionId,
          pendingAttachments.map(attachment => ({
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
                agentId,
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
              agentId,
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
            onDeliveryFailure: restoreAttachmentsAfterFailedSend,
          });
        }
      } finally {
        setLocalSendPending(false);
      }
    },
    [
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
      sessionForTimeline.id,
      sessionId,
      sessionIdForStreams,
      agentId,
      agent?.name,
      markSessionActive,
      updateLocalSessionContext,
      attachmentSessionId,
      buildAttachmentPayloads,
      clearPendingAttachment,
      getPendingAttachments,
      showError,
      isVoiceMode,
      shouldShowTransientVoiceUserMessage,
      stopTTSPlayback,
      addLocalOptimisticTextMessage,
      appendQueuedMessageLocally,
      effectivePendingApproval,
      visiblePendingApproval,
      handleRejectTool,
      acknowledgeApprovalResolution,
      handleQueuePendingMessage,
      chatActiveSessionEntry,
      isConnectionDegraded,
      isPublicLayout,
      clearStickyApproval,
      suppressPendingApproval,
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
    agentId,
    mode,
    isOpen,
    isVoiceMode,
    setIsVoiceMode,
    recordingState,
    startRecording,
    stopRecording,
    setIdle,
    hasElectronOverlay: INLINE_VOICE_MODE_ENABLED ? false : hasElectronOverlay,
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
    localSendPending: (localSendPending || queueing) && !locallyAborted,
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
    isVisiblePendingApprovalPending: visiblePendingApproval?.status === 'pending',
    canSend,
    hasPendingApprovalForMessage: Boolean(
      (visiblePendingApproval ?? effectivePendingApproval) && message.trim().length > 0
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
  const suppressInputSuggestions =
    stopAvailable ||
    isChatActive ||
    chatSessionRecordActive ||
    hasRemoteChatSessionContext ||
    loading ||
    hydratingSession ||
    localSendPending;
  // Empty new chats hydrate with zero messages. Treating that as input loading
  // turns Send into Stop and swallows the first user message.
  const shouldShowHydrationAsInputLoading =
    Boolean(props.conversationLoading) &&
    hydratingSession &&
    !isPublicLayout &&
    !hasHydratedSessionActivity;

  const { handleReportIssue, handleAgentClick } = useChatHeaderActions({
    agentId,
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
    ? workspaceThemeActive
      ? 'chat-dialog-card-theme border shadow-[0_35px_120px_rgb(var(--aglit-theme-primary-rgb,56_189_248)/0.18)]'
      : 'border border-slate-700/60 bg-slate-950/90 shadow-[0_35px_120px_rgba(14,84,143,0.45)]'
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

  const timelinePane = (
    <div ref={timelineContainerRef} className="flex flex-1 min-h-0 w-full flex-col overflow-hidden">
      <TextChatTimeline
        deviceId={effectiveRemoteDeviceId}
        sessionId={sessionIdForStreams ?? sessionForTimeline.id}
        agentId={agentId}
        sessionProp={sessionForTimeline}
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
        filteredExamplePhrases={isMiniChatDialog ? examplePhrases : undefined}
        onExamplePhraseSelect={isMiniChatDialog ? handleExamplePhraseClick : undefined}
        showExampleChipsInEmptyState={false}
        compactSizing={useUniversalWindowedSizing}
        hasOlderHistory={hasOlderHistory}
        loadingOlderHistory={loadingOlderHistory}
        onLoadOlderHistory={loadOlderHistory}
        taskActionCard={
          windowed ? (
            <TaskAdmissionBanner
              taskId={linkedTaskId}
              sessionId={sessionIdForStreams ?? sessionForTimeline.id}
              agentId={agentId}
              executionStatus={chatActiveSessionEntry?.executionStatus ?? null}
              userStopped={
                locallyAborted ||
                wasManuallyStoppedSession ||
                Boolean(chatActiveSessionEntry?.recentStopAt)
              }
              awaitingClarification={awaitingUserMessage}
              deviceId={effectiveRemoteDeviceId}
              workspaceId={workspaceId ?? remoteRouteWorkspaceId}
            />
          ) : null
        }
      />
    </div>
  );

  const handleCollapsedPreviewExpand = useCallback(
    (previewSessionId: string, stream: LiveStream) => {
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
          agentId: stream.agentId || agentId,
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
      if (clickAction === 'open-desktop-fullscreen' || clickAction === 'focus-target') {
        // Prepare the live stage without waiting for remote activation. Only
        // show historical frames if the exact target cannot be activated.
        const openCanonicalStage = () => {
          setActivityDialogStream(null);
          setHasExplicitPublicStreamExpansion(true);
          const expansionTarget = resolveCollapsedPreviewExpansionTarget({
            stream,
            desktopStream,
            isCompactViewport: isCompactPublicViewport || isMobileEmbeddedPublicChat,
          });
          if (expansionTarget) {
            openLiveStreamWithTracking(
              expansionTarget.sessionId || previewSessionId,
              expansionTarget.streamId,
              'collapsed_preview'
            );
          } else {
            // A browser/app thumbnail focuses its target but opens the computer on iPhone.
            onRequestStreamSelect?.();
            void handleOpenComputer({ targetSessionId: previewSessionId }).catch(error =>
              console.warn('[ChatDialog] Failed to open thumbnail desktop:', error)
            );
          }
          if (isDesktopSplitLayout) {
            setIsSplitStreamPaneCollapsed(false);
          }
        };
        if (clickAction === 'open-desktop-fullscreen') {
          openCanonicalStage();
          return;
        }
        void openStreamAuditTarget({
          stream,
          agentId: stream.agentId || agentId,
          sessionId: stream.sessionId || previewSessionId,
          workspaceId: sharedWorkspaceId,
          deviceId: effectiveRemoteDeviceId,
          onOpening: openCanonicalStage,
          onOpenFrames: () => setActivityDialogStream(stream),
          onFocused: () =>
            setActivityDialogStream(current =>
              current?.streamId === stream.streamId ? null : current
            ),
          onOpenHistory: () => setActivityDialogStream(stream),
          onError: showInfo,
        });
        return;
      }
    },
    [
      agentId,
      desktopStream,
      effectiveRemoteDeviceId,
      handleOpenComputer,
      handleOpenTerminal,
      isCompactPublicViewport,
      isDesktopSplitLayout,
      isMobileEmbeddedPublicChat,
      onRequestStreamSelect,
      openLiveStreamWithTracking,
      sharedWorkspaceId,
      showInfo,
    ]
  );

  const terminalStreamsForChat = useMemo(
    () =>
      orderedStreams.filter(
        stream => resolveCollapsedPreviewClickAction(stream) === 'open-terminal-dialog'
      ),
    [orderedStreams]
  );

  const auditStreams = useMemo(
    () =>
      getVisibleCollapsedStreams({
        orderedStreams,
        isPublicLayout: false,
        shouldRenderPublicSplitLayout: false,
        livePublicPaneStream: null,
      }),
    [orderedStreams]
  );
  const visibleCollapsedStreams = useMemo(() => {
    const fileActivityStreams = getSessionFileActivityCollapsedStreams(orderedStreams, {
      hidden: isVoiceMode,
    });
    if (
      !shouldShowCollapsedStreamPreviews({
        isVoiceMode,
        isPublicLayout,
        isExistingRouteChatSession,
        hasVisibleChatMessages,
        windowed,
        isMiniChat: isMiniChatDialog,
      })
    ) {
      // Compact chats retain navigation thumbnails beside the single desktop viewer.
      if (isCompactPublicViewport && !isMiniChatDialog) {
        return getCompactPublicCollapsedStreams(orderedStreams, fileActivityStreams, {
          includeDesktop: !props.additionalStreamPreview,
        });
      }
      return fileActivityStreams;
    }
    const collapsedStreams = getVisibleCollapsedStreams({
      orderedStreams,
      isPublicLayout,
      suppressPublicStreamPane: suppressPublicStreamPaneResolved,
      shouldRenderPublicSplitLayout,
      livePublicPaneStream,
      intendedPublicPaneStream: publicPaneStream,
      includeDesktopStream:
        isCompactPublicViewport &&
        !isMiniChatDialog &&
        !props.additionalStreamPreview &&
        !suppressPublicStreamPaneResolved,
    });
    // The persistent viewer needs a compact destination. Desktop streams are normally filtered
    // from mini-chat thumbnails, so add only the selected stream instead of exposing every
    // desktop capture owned by the session.
    return ensurePersistentMiniStreamDestination({
      streams: collapsedStreams,
      selectedStream: livePublicPaneStream,
      // The web SPA owns one persistent workspace/device stream stage outside
      // compact chat cards. A dock card with an explicitly suppressed stream pane
      // must not create a second viewer or steal the connected media during minimize.
      enabled: isMiniChatDialog && !suppressPublicStreamPaneResolved,
    });
  }, [
    hasVisibleChatMessages,
    isCompactPublicViewport,
    props.additionalStreamPreview,
    isExistingRouteChatSession,
    isMiniChatDialog,
    isPublicLayout,
    isVoiceMode,
    livePublicPaneStream,
    orderedStreams,
    publicPaneStream,
    suppressPublicStreamPaneResolved,
    shouldRenderPublicSplitLayout,
    windowed,
  ]);

  const isPersistentLiveStreamExpanded = Boolean(
    livePublicPaneStream &&
    !isRemoteScopedWorkspaceFileEditorSurface &&
    !isTerminalVisibleInPublicPane &&
    (shouldRenderPublicStreamOnlyLayout ||
      shouldRenderPublicSplitLayout ||
      shouldRenderPublicStackedStreamLayout)
  );

  const chatPaneContent = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="relative flex flex-1 min-h-0 flex-col">
        {/* Reserve the same thumbnail space in voice and text modes. */}
        {visibleCollapsedStreams.length > 0 || props.additionalStreamPreview ? (
          <div
            className={
              isPublicLayout || windowed
                ? 'flex shrink-0 items-center justify-start px-3 pt-2 pb-1'
                : 'flex shrink-0 items-center justify-start pl-2 pr-2 pt-2 pb-1'
            }
          >
            <div className="flex min-w-0 max-w-full items-center justify-start gap-2">
              <div className="flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent">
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
                          ? (effectiveRemoteDevice?.deviceName ??
                            stream.displayName ??
                            stream.windowName ??
                            stream.appName ??
                            null)
                          : (stream.displayName ?? stream.windowName ?? stream.appName ?? null)
                      }
                      workspaceId={workspaceId}
                      deviceId={effectiveRemoteDeviceId}
                      emphasized={useUniversalWindowedSizing && !isMiniChatDialog}
                      selected={stream.streamId === livePublicPaneStream?.streamId}
                      allowLiveWebRtcPreview={
                        !isPublicLayout &&
                        !suppressPublicStreamPaneResolved &&
                        !isPersistentLiveStreamExpanded &&
                        !isDesktopStream(stream)
                      }
                      liveSurfaceTargetRef={
                        stream.streamId === livePublicPaneStream?.streamId &&
                        !suppressPublicStreamPaneResolved &&
                        !isPersistentLiveStreamExpanded &&
                        !isDesktopStream(stream)
                          ? setCollapsedLiveStreamTarget
                          : undefined
                      }
                      onExpand={() => handleCollapsedPreviewExpand(previewSessionId, stream)}
                      onOpenAudit={() => setActivityDialogStream(stream)}
                    />
                  );
                })}
                {props.additionalStreamPreview}
              </div>
            </div>
          </div>
        ) : null}

        <div
          className={`flex flex-1 min-h-0 min-w-0 flex-col ${
            useUniversalWindowedSizing ? 'px-1 pt-1 pb-3' : 'px-1 pt-3 pb-3 sm:px-3 sm:pb-3'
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

      <footer
        className={`${
          isPublicLayout
            ? 'flex-none border-t border-neutral-200 bg-white'
            : workspaceThemeActive
              ? 'chat-dialog-footer-theme flex-none border-t'
              : 'flex-none border-t border-slate-800/60 bg-slate-900/80'
        } ${
          useUniversalWindowedSizing
            ? isPublicLayout
              ? 'px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]'
              : 'px-2 py-2'
            : 'px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:pb-[max(1rem,env(safe-area-inset-bottom))] sm:pt-4'
        } ${windowed && !isMiniChatDialog ? 'chat-chrome-main-gradient rounded-b-[16px]' : ''}`}
      >
        <ChatInputPanel
          sessionId={sessionIdForStreams ?? voiceSessionId}
          showUnsafeWarning={false}
          followUpMessage={message}
          placeholder={messagePlaceholder}
          onMessageChange={setMessage}
          onAbort={stopAvailable ? abortStreaming : undefined}
          onSendClick={messageOverride => void handleSend(messageOverride)}
          followUpDisabled={sendDisabled}
          showEnqueueButtonOverride={showQueuePendingButton}
          layout={inlineMode ? 'inline' : 'default'}
          voiceInputMode={resolvedVoiceInputMode}
          voiceModeActiveOverride={isVoiceMode}
          allowAppCapture={resolvedAllowAppCapture}
          allowCameraCapture={resolvedAllowCameraCapture}
          allowAudioCapture={resolvedAllowAudioCapture}
          allowVideoCapture={resolvedAllowVideoCapture}
          allowSketchCapture={resolvedAllowSketchCapture}
          isLoadingOverride={
            effectiveLoading ||
            shouldShowHydrationAsInputLoading ||
            localSendPending ||
            stopAvailable
          }
          suggestions={{
            followUpSuggestions: suppressInputSuggestions
              ? []
              : sessionForTimeline?.followUpSuggestions,
            prewarmSuggestions: [],
            learnedSuggestions: [],
            awaitingUserMessage:
              !suppressInputSuggestions &&
              userMessageSentCounter === 0 &&
              !sessionForTimeline.messages?.some(
                message => message.role === 'user' && !message.hidden
              ) &&
              awaitingUserMessage,
            onSuggestionClick: handleFollowUpSuggestionClick,
          }}
          quotaNotice={providerQuotaNotice ?? undefined}
          todo={{
            onQueueClick: handleQueue,
            onEnqueueClick: handleQueue,
            onQueuePendingMessage: handleQueuePendingMessage,
            onOpenDialogRequest: () => {
              trackChatInteraction('chat_queue_dialog_opened', {
                source: 'chat_input',
              });
              void refreshQueuedMessages();
            },
            queueing,
            queuedMessages,
            queuedPendingCount,
            dialogProps: {
              sessionId: sessionIdForStreams,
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

  const remoteNewChatWorkspaceId = workspaceId ?? remoteRouteWorkspaceId ?? null;
  const remoteNewChatHref = useMemo(() => {
    if (!isRemoteScopedPublicLayout || !effectiveRemoteDeviceId || !remoteNewChatWorkspaceId) {
      return null;
    }
    return buildRemoteAccessViewPath(effectiveRemoteDeviceId, remoteNewChatWorkspaceId, {
      page: 'new-chat',
      sessionId: null,
    });
  }, [effectiveRemoteDeviceId, isRemoteScopedPublicLayout, remoteNewChatWorkspaceId]);
  const handleLogoNewChatClick = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>) => {
      if (
        !remoteNewChatHref ||
        !effectiveRemoteDeviceId ||
        !remoteNewChatWorkspaceId ||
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
        workspaceId: remoteNewChatWorkspaceId,
        view: 'new-chat',
        sessionId: null,
      });
    },
    [effectiveRemoteDeviceId, pushRemoteRoute, remoteNewChatHref, remoteNewChatWorkspaceId]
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
        livePublicPaneStream ? 'right-11' : 'right-2'
      }`}
      style={{ zIndex: 999 }}
      title={publicStreamPaneCloseLabel}
      aria-label={publicStreamPaneCloseLabel}
    >
      <X className="h-4 w-4" />
    </button>
  );
  const mobileLandscapeStreamBackButton = isMobileLandscapeSplitViewport ? (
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
    isCompactPublicViewport && shouldRenderPublicStreamOnlyLayout ? (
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
      {isRemoteScopedWorkspaceFileEditorSurface ? (
        <RemoteFileEditorPage
          agentId={agentId ?? null}
          sessionId={sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? null}
          workspaceId={workspaceId}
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
          agentId={agentId ?? null}
          workspaceId={workspaceId}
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
        <div ref={setExpandedLiveStreamTarget} className="h-full min-h-0 w-full min-w-0" />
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
                workspaceThemeActive
                  ? 'chat-dialog-action-theme'
                  : 'border border-slate-700/70 bg-slate-900/70 text-slate-100 hover:bg-slate-800'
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

  const persistentLiveStreamSurface =
    livePublicPaneStream && !suppressPublicStreamPaneResolved ? (
      <PersistentLiveStreamSurface
        target={
          isPersistentLiveStreamExpanded ? expandedLiveStreamTarget : collapsedLiveStreamTarget
        }
        surfaceRef={setPersistentLiveStreamHostRef}
        passThroughPointerEvents={isMiniChatDialog && !isPersistentLiveStreamExpanded}
        transitionName={desktopStreamTransitionName(
          sessionId ?? sessionForTimeline.id ?? sessionIdForStreams ?? 'pending'
        )}
      >
        <LiveStreamWindow
          event={livePublicPaneStream}
          attachmentSessionId={
            sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? undefined
          }
          workspaceId={workspaceId}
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
          showControls={isPersistentLiveStreamExpanded && !shouldRenderPublicSplitLayout}
          showFooter={isPersistentLiveStreamExpanded}
          borderless={true}
          className="h-full w-full overflow-hidden border-0 bg-transparent shadow-none"
          suppressInteractionBlockedNotice={!isPersistentLiveStreamExpanded}
          suppressInternalLandscapeRotation={isMobileLandscapeSplitViewport}
          suppressStatusOverlay={!isPersistentLiveStreamExpanded}
          onToggleFullscreen={() => {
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
          showDesktopActionControls={
            isPersistentLiveStreamExpanded && shouldRenderPublicStreamOnlyLayout
          }
          showAppPickerControl={false}
        />
      </PersistentLiveStreamSurface>
    ) : null;

  const chatHeader = headerOverride ? (
    headerOverride
  ) : !hideHeader ? (
    <DesktopChatHeader
      agent={agent}
      agentId={agentId}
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
      project={persistedTaskMetadata?.project}
      onOpenProject={openProject}
      projectPending={projectPending}
      onExpand={!windowed && hasElectronOverlay ? openOverlay : undefined}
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
      className={`${mainPanelClasses} ${workspaceThemeActive ? 'workspace-chat-theme-active' : ''}`}
      style={workspaceThemeActive ? workspaceThemeStyle : undefined}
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
            shouldRenderPublicSplitLayout && !workspaceThemeActive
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
              ...(workspaceThemeActive
                ? {
                    borderColor: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.14)',
                    background: 'transparent',
                  }
                : {}),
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
      agentId={agentId}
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
  const expandedDialogStream =
    activityDialogStream &&
    (activityDialogStream.status === 'ended' ||
      activityDialogStream.status === 'error' ||
      canRenderInLiveStreamSurface(activityDialogStream))
      ? activityDialogStream
      : null;
  const shouldRenderExpandedStreamDialog = expandedDialogStream !== null;
  const expandedStreamParticipant = sharedParticipants.find(
    participant => participant.sessionId === expandedDialogStream?.sessionId
  );
  const terminalParticipant = sharedParticipants.find(
    participant => participant.sessionId === thumbnailTerminalSession?.sessionId
  );
  const expandedStreamDialog = shouldRenderExpandedStreamDialog ? (
    <ActivityStreamDialog
      isOpen={true}
      stream={expandedDialogStream}
      interactionBlocked={Boolean(
        !isPublicLayout && shouldShowApprovalDialog && effectivePendingApproval
      )}
      sessionId={
        expandedDialogStream?.sessionId ??
        resolveStreamSessionId(sessionIdForStreams, sessionForTimeline.id, sessionId)
      }
      agentId={expandedStreamParticipant?.agentId ?? agentId ?? null}
      workspaceId={sharedWorkspaceId}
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
      agentId={terminalParticipant?.agentId ?? agentId ?? null}
      workspaceId={sharedWorkspaceId}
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
      agentId={agentId}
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
        agentId: analyticsAgentId,
      }}
      participants={sharedParticipants}
      auditStreams={auditStreams}
      onOpenAuditStream={setActivityDialogStream}
      workspaceId={sharedWorkspaceId}
      deviceId={effectiveRemoteDeviceId}
    />
  );
  const remoteCameraProviderProps = {
    sessionId: sessionId ?? null,
    agentId: agentId ?? null,
    onCameraRequest: handleRemoteCameraRequest,
    onCameraError: handleRemoteCameraError,
    onApprovalControls: handleRemoteCameraApprovalControls,
  } as const;

  if (!isOpen) {
    return null;
  }

  const hideOverlayDialogs = avatarOverlayActive && !isPublicLayout && !windowed;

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
                ...(workspaceThemeActive ? workspaceThemeStyle : {}),
                background: useCardChrome
                  ? workspaceThemeActive
                    ? 'linear-gradient(135deg, var(--aglit-theme-bg-start, rgba(15, 23, 42, 0.98)) 0%, var(--aglit-theme-app-bg, rgba(15, 23, 42, 0.98)) 58%, var(--aglit-theme-bg-end, rgba(30, 41, 59, 0.98)) 100%)'
                    : 'linear-gradient(135deg, rgba(15, 23, 42, 0.98) 0%, rgba(30, 41, 59, 0.98) 100%)'
                  : 'transparent',
                borderRadius: useCardChrome ? '16px' : 'inherit',
                border: useCardChrome
                  ? workspaceThemeActive
                    ? '1px solid rgb(var(--aglit-theme-primary-rgb, 148 163 184) / 0.24)'
                    : '1px solid rgba(148, 163, 184, 0.2)'
                  : 'none',
                boxShadow: useCardChrome
                  ? workspaceThemeActive
                    ? '0 25px 50px -12px rgb(0 0 0 / 0.5), 0 0 42px rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.12)'
                    : '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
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
          ...(workspaceThemeActive ? workspaceThemeStyle : {}),
          background: useCardChrome
            ? workspaceThemeActive
              ? 'linear-gradient(135deg, var(--aglit-theme-bg-start, rgba(15, 23, 42, 0.98)) 0%, var(--aglit-theme-app-bg, rgba(15, 23, 42, 0.98)) 58%, var(--aglit-theme-bg-end, rgba(30, 41, 59, 0.98)) 100%)'
              : 'linear-gradient(135deg, rgba(15, 23, 42, 0.98) 0%, rgba(30, 41, 59, 0.98) 100%)'
            : 'transparent',
          borderRadius: useCardChrome ? '16px' : 'inherit',
          border: useCardChrome
            ? workspaceThemeActive
              ? '1px solid rgb(var(--aglit-theme-primary-rgb, 148 163 184) / 0.24)'
              : '1px solid rgba(148, 163, 184, 0.2)'
            : 'none',
          boxShadow: useCardChrome
            ? workspaceThemeActive
              ? '0 25px 50px -12px rgb(0 0 0 / 0.5), 0 0 42px rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.12)'
              : '0 25px 50px -12px rgba(0, 0, 0, 0.5)'
            : 'none',
        }}
      >
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">{mainPanel}</div>
      </div>
    </div>
  ) : !hideOverlayDialogs ? (
    dialogContent
  ) : null;

  return (
    <RemoteCameraProvider {...remoteCameraProviderProps}>
      <>
        {mainContent}
        {isPublicLayout || windowed ? settingsDialogPortal : null}
        {renameDialog}
        {deleteDialog}
        {!hideOverlayDialogs ? (
          <ChatToolApprovalDialog
            pendingApprovals={currentSession?.pendingApprovals ?? []}
            ownerScope={
              effectiveRemoteDeviceId && sharedWorkspaceId && currentSession?.agentId
                ? {
                    deviceId: effectiveRemoteDeviceId,
                    workspaceId: sharedWorkspaceId,
                    agentId: currentSession.agentId,
                  }
                : undefined
            }
            taskId={linkedTaskId}
            ticketId={persistedTaskMetadata?.ticketLabel}
            taskTitle={persistedTaskTitle}
            pendingApproval={effectivePendingApproval}
            shouldShow={shouldShowApprovalDialog}
            approvalExecution={approvalMockExecution}
            approvalRequestText={approvalRequestText}
            approvalPreview={approvalPreview}
            sessionId={sessionIdForStreams}
            isApproving={approvalLoadingState.isApproving}
            isRejecting={approvalLoadingState.isRejecting}
            trackChatInteraction={trackChatInteraction}
            onDismiss={dismissApprovalDialog}
            onApproveTool={handleApproveTool}
            onRequestToolRejection={requestToolRejection}
          />
        ) : null}
        <ChatReasoningDialogs
          isAssistantReasoningOpen={isAssistantReasoningOpen}
          assistantReasoningMessages={assistantReasoningMessages}
          fallbackToolExecutions={sessionForTimeline?.toolExecutions ?? []}
          formatTimestamp={DEFAULT_FORMAT_TIMESTAMP}
          sessionId={sessionIdForStreams}
          compact={useUniversalWindowedSizing}
          scrollRef={assistantReasoningScrollRef}
          pendingToolApproval={visiblePendingApproval}
          approvingToolId={approvingToolId}
          quotaNotice={providerQuotaNotice ?? undefined}
          reasoningSelectedTool={reasoningSelectedTool}
          onCloseAssistantReasoning={handleCloseAssistantReasoning}
          onSelectReasoningTool={setReasoningSelectedTool}
          setActiveStreamId={setActiveStreamId}
          trackChatInteraction={trackChatInteraction}
        />
        {!hideOverlayDialogs ? (
          <ProviderQuotaDialog
            isOpen={providerQuotaDialogOpen}
            dialog={providerQuotaDialog}
            onClose={dismissProviderQuotaDialog}
            onAbortStreaming={abortStreaming}
          />
        ) : null}
        {!hideOverlayDialogs ? (
          <ChatAutopilotConfirmDialog
            isOpen={autopilotConfirmOpen}
            onResolve={handleAutopilotConfirmClose}
          />
        ) : null}
        {!hideOverlayDialogs ? rejectReasonDialog : null}
        {terminalStreamDialog}
        {expandedStreamDialog}
        <FilePreviewDialog
          isOpen={Boolean(filePreviewStream)}
          stream={filePreviewStream}
          sessionId={sessionIdForStreams ?? sessionForTimeline.id ?? sessionId}
          workspaceId={workspaceId}
          deviceId={effectiveRemoteDeviceId}
          onClose={() => setFilePreviewStream(null)}
        />
      </>
    </RemoteCameraProvider>
  );
});
