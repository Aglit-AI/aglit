import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  AgentSecurityConfig,
  LiveStream,
  P1ChatInput,
  Provider,
  ProviderModelSettings,
  SessionConversation,
  SessionMessage,
  SessionPausedAction,
  ToolExecutionRecord,
  VisualFrame,
} from '@aglit-ai/types';
import {
  AVATAR_MODELS,
  createToolPresentation,
  deriveStreamTitle,
  getAvatarModel,
  getToolSchema,
  normalizeProviderInput,
  providerDisplayLabel,
} from '@aglit-ai/types';
import { Brain, BrainCircuit, Bug, Loader2, MoreHorizontal, Settings, Shield, X } from 'lucide-react';

import analyticsService from '../../../analytics';
import { chatAPI } from '../../../api/chat-api';
import { useConversationPipeline } from '../../../hooks/useConversationPipeline';
import { useEscapeToClose } from '../../../hooks/useEscapeToClose';
import { useIntervalRotation } from '../../../hooks/useIntervalRotation';
import { useToast } from '../../../hooks/useToast';
import { executeTool } from '../../../hooks/useToolsAPI';
import { useAllTools } from '../../../hooks/useUser';
import { useVoicePlayback } from '../../../hooks/useVoicePlayback';
import { useVoiceService } from '../../../hooks/useVoiceService';
import { useTypedTranslation } from '../../../i18n';
import { useAgentStore, type Agent } from '../../../stores/agentStore';
import { useAttachmentStore } from '../../../stores/attachmentStore';
import {
  deriveStreamTargetHints,
  findStreamForToolPreview,
  getStreamTitle,
  getVisualFrames,
  hasUniqueStreamTargetTuple,
  isDesktopStream,
  isFileStream,
  isStreamRunning,
  isTerminalStream,
  streamMatchesTargetTuple,
  useLiveStreamStore,
  type SessionStreamMap,
} from '../../../stores/liveStreamStore';
import { usePageStore } from '../../../stores/pageStore';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { useSettingsStore } from '../../../stores/settingsStore';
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
import { getAssetPath } from '../../../utils/assets';
import {
  getChatLaunchError,
  getChatLaunchSessionId,
  resolveLatestChatSessionId,
} from '../../../utils/chatLaunchResult';
import {
  ENABLE_QUEUE_BUTTON_DEBUG_LOGS,
  ENABLE_SESSION_DEBUG_LOGS,
  ENABLE_TOOL_APPROVAL_DEBUG_LOGS,
  ENABLE_VOICE_SERVER_LOOP,
  sessionDebugLog,
} from '../../../utils/debugFlags';
import { usePerformanceMonitor } from '../../../utils/performanceMonitor';
import {
  type ProviderAuthMode,
  getProviderUpgradeUrl,
  isProviderAuthenticated,
} from '../../../utils/providerAuth';
import { resolveSessionAssetSrc } from '../../../utils/sessionAssetUtils';
import { fetchProviderSetupStatus } from '../../../utils/setupChecks';
import { requireTouchId, shouldRequireTouchId } from '../../../utils/touchId';
import { useWhyDidYouUpdate } from '../../../utils/useWhyDidYouUpdate';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import { AnchoredLauncherMenu, LauncherMenuItem } from '../../AnchoredLauncherMenu';
import { Dialog } from '../../Dialog';
import {
  type HomeAgentSettingsDialogKey,
  HomeAgentSettingsDialogs,
} from '../../home/HomeAgentSettingsDialogs';
import { fetchArrayBufferWithSignedHeaders } from '../../shared/SecureMedia';
import AssistantReasoningDialog from '../AssistantReasoningDialog';
import { stripPastedTags } from '../PastedContentInput';
import {
  type RemoteCameraApprovalControls,
  RemoteCameraProvider,
  type RemoteCameraRequest,
} from '../RemoteCameraCapture';
import { ToolDetailDialog } from '../ToolDetailDialog';
import { CollapsedStreamPreview } from '../live-stream/CollapsedStreamPreview';
import { LiveStreamWindow } from '../live-stream/LiveStreamWindow';
import {
  getWebRtcLiveStreamKey,
  requestWebRtcRetryForStream,
} from '../live-stream/webRtcLiveStreamState';
import { ChatInputPanel } from '../shared/ChatInputPanel';
import {
  SKETCH_APP_ICON,
  SKETCH_APP_ID,
  SKETCH_APP_NAME,
  SKETCH_WINDOW_NAME,
} from '../sketch/sketchConstants';
import {
  type AssistantChainMessage,
  TextChatTimeline,
  areAssistantChainsEqual,
  buildAssistantDialogChain,
  buildAssistantMessageKey,
  buildTimelineItems,
  collapseAssistantTimelineItems,
} from '../text/TextChatTimeline';
import { normalizeToolIdentifier } from '../toolIdentifiers';
import {
  computeClickOverlay,
  deriveOverlayFromAnnotations,
  isRenderablePreviewFramePath,
} from '../utils/toolPreview';
import {
  resolvePendingApprovalRequest,
  resolvePendingToolReason,
  resolveToolReason,
} from '../utils/toolReason';
import { VoiceChatContainer, preloadVRM } from '../voice';
import {
  getStoredAudioDevice,
  getStoredAudioOutputDevice,
  storeAudioDevice,
  storeAudioOutputDevice,
} from '../voice/VoiceWaveButton';
import { AgentMemoryDialog } from './AgentMemoryDialog';
import { ChatAutopilotConfirmDialog } from './ChatAutopilotConfirmDialog';
import { ChatDeleteDialog } from './ChatDeleteDialog';
import { ChatRenameDialog } from './ChatRenameDialog';
import { ChatSettingsDialogPortal } from './ChatSettingsDialogPortal';
import { DesktopChatHeader } from './DesktopChatHeader';
import { DesktopMirroringDialog } from './DesktopMirroringDialog';
import { ProviderQuotaDialog } from './ProviderQuotaDialog';
import { ProviderReloginDialog } from './ProviderReloginDialog';
import { TerminalMirroringDialog } from './TerminalMirroringDialog';
import { useChatSettingsStore } from './chatSettingsStore';
import {
  publishChatStreamEvent,
  type ChatStreamEventEnvelope,
  useChatStreamEventSubscription,
} from './chatStreamEventBusStore';
import type {
  AttachmentPayload,
  ChatAgentSummary,
  ChatDialogProps,
  StreamPreferences,
} from './types';
import { ROOT_AGENT_ID } from './types';
import { useAutoApproveHandler } from './useAutoApproveHandler';
import { useAvatarOverlay } from './useAvatarOverlay';
import {
  LIVE_STREAM_HYDRATION_TAIL,
  OLDER_SESSION_HISTORY_PAGE_SIZE,
  STREAM_STALE_BASE_MS,
  STREAM_STALE_WITH_TEXT_MS,
  STREAM_STALE_WHILE_RECONNECTING_MS,
  STREAM_RECOVERY_RETRY_MS,
  TEXT_CHAT_SLOW_FILLER_VARIATIONS,
  logRecentChatDebug,
  queuedTodoRefreshCache,
  queuedTodoRefreshInflight,
  forwardEventToAvatarOverlay,
  toAgentSummary,
  asRecord,
  getConversationHistoryHydrationSignature,
  ensureDate,
  normalizeConversationToolExecutions,
  ensureClientMessageId,
  serializeEvent,
  isConversationHistoryFullyHydrated,
  isAuthErrorMessage,
  resolveSessionIdForRef,
  shouldSuppressSlowTextFillers,
  type SessionEvent,
  type SessionContextSnapshot,
  type StreamEvent,
} from './chatDialogStateHelpers';
import { useChatDialogSessionContext } from './useChatDialogSessionContext';
import { useChatDialogViewState } from './useChatDialogViewState';
import { useChatDialogLiveStreamsView } from './useChatDialogLiveStreamsView';
import { useChatDialogOpenHydration } from './useChatDialogOpenHydration';
import { useChatDialogProactivePhrases } from './useChatDialogProactivePhrases';
import { useChatSessionEventCache } from './useChatSessionEventCache';
import { useChatInput } from './useChatInput';
import { useChatInputActions } from './useChatInputActions';
import { useChatTodo } from './useChatTodo';
import { useChatSessionControls } from './useChatSessionControls';
import { useChatTitleRename } from './useChatTitleRename';
import { useDialogState } from './useDialogState';
import { useLiveStreamReconcilePoll } from './useLiveStreamReconcilePoll';
import { useLiveStreams } from './useLiveStreams';
import { useLiveStreamUI } from './useLiveStreamUI';
import { useProviderQuotaDialogSync } from './useProviderQuotaDialogSync';
import { useRejectReasonDialog } from './useRejectReasonDialog';
import { useRemoteUiBridgeEvents } from './useRemoteUiBridgeEvents';
import { useSessionActions } from './useSessionActions';
import { defaultHistoryPaginationState, useSessionHistory } from './useSessionHistory';
import { useLiveStreamEnvelopeEvents } from './useLiveStreamEnvelopeEvents';
import { useMessageStreamEvents } from './useMessageStreamEvents';
import { useSessionEventProcessor } from './useSessionEventProcessor';
import { useSessionLifecycle } from './useSessionLifecycle';
import { useSessionPreludeEvents } from './useSessionPreludeEvents';
import { useSessionConfigSummary } from './useSessionConfigSummary';
import { useSessionProfiles } from './useSessionProfiles';
import { useSessionTerminationEvents } from './useSessionTerminationEvents';
import { useToolStateEvents } from './useToolStateEvents';
import { useToolTimelineEvents } from './useToolTimelineEvents';
import {
  type ProviderErrorStreamEvent,
  useProviderErrorEvents,
} from './useProviderErrorEvents';
import {
  buildPendingApprovalFromToolStart,
  isStalePendingApprovalError,
  resolveToolApprovalSignal,
  shouldQueueTextInputForPendingApproval,
} from './useToolApproval';
import { useToolApprovalUI } from './useToolApprovalUI';
import { useToolApprovals } from './useToolApprovals';
import { useToolSummary } from './useToolSummary';

type SetAgentModeInput = Extract<P1ChatInput, { action: 'set_agent_mode' }>;
type SetVoiceModeInput = Extract<P1ChatInput, { action: 'set_voice_mode' }>;
type SetProviderSettingsInput = Extract<P1ChatInput, { action: 'set_provider_settings' }>;

const ENABLE_CHAT_DIALOG_STREAM_DEBUG_LOGS = false;
const AUTO_APPROVE_TOUCH_ID_TTL_MS = 30000;

const chatDialogStreamLog = (...args: unknown[]): void => {
  if (ENABLE_CHAT_DIALOG_STREAM_DEBUG_LOGS) {
    console.log(...args);
  }
};

// Inline helpers for approval preview
const toIdentifierString = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
};

const isClickToolIdentifier = (id: string): boolean =>
  id?.includes('_click') || id?.endsWith('click') || id?.includes('pointer');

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

const MAX_FOLLOW_UP_SUGGESTIONS = 6;
const EXCALIDRAW_ATTACHMENT_MIME = 'application/vnd.excalidraw+json';
const PUBLIC_CHAT_SIDEBAR_MIN_WIDTH_PX = 320;

const CHAT_INPUT_PLACEHOLDER_HINTS: readonly string[] = ['Aa'];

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


const normalizeVoiceTranscript = (value: string): string =>
  String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}\s'".,!?-]/gu, '');

const areLikelyDuplicateTranscriptions = (a: string, b: string): boolean => {
  const left = normalizeVoiceTranscript(a);
  const right = normalizeVoiceTranscript(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length >= 8 && right.length >= 8) {
    return left.includes(right) || right.includes(left);
  }
  return false;
};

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
  const visibleMessages = Array.isArray(messages)
    ? messages.filter(message => message?.hidden !== true)
    : [];
  return visibleMessages.some(
    message => message?.role === 'assistant' && hasAssistantDisplayableContent(message)
  );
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

const resolveStreamEntryRecency = (entry: LiveStream): number => {
  // TEMP: Disabled last-tool-activity recency to avoid UI reordering by recent tool use.
  // Priority 1: Use latestAnnotationTimestamp (last tool activity time)
  // if (
  //   typeof entry.latestAnnotationTimestamp === 'number' &&
  //   Number.isFinite(entry.latestAnnotationTimestamp)
  // ) {
  //   return entry.latestAnnotationTimestamp;
  // }
  //
  // Priority 2: Use last annotation timestamp from array (last tool activity time)
  // if (Array.isArray(entry.annotations) && entry.annotations.length > 0) {
  //   const annotation = entry.annotations[entry.annotations.length - 1];
  //   if (annotation && typeof annotation.timestamp === 'number') {
  //     return annotation.timestamp;
  //   }
  // }

  // Priority 3: Use createdAt (stream creation time)
  if (typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt)) {
    return entry.createdAt;
  }

  // Priority 4: Use timestamp or updatedAt as fallback
  if (typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)) {
    return entry.timestamp;
  }

  if (typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)) {
    return entry.updatedAt;
  }

  // Final fallback: session start time (use 0 as placeholder - session start time not available here)
  return 0;
};

const getLatestVisualFrameEntry = (stream?: LiveStream | null): VisualFrame | null => {
  if (!stream?.frames || stream.frames.length === 0) {
    return null;
  }
  for (let i = stream.frames.length - 1; i >= 0; i -= 1) {
    const frame = stream.frames[i];
    if (
      frame &&
      frame.type === 'visual' &&
      isRenderablePreviewFramePath((frame as VisualFrame).path)
    ) {
      return frame as VisualFrame;
    }
  }
  return null;
};

const sanitizeSuggestionList = (input: unknown): string[] => {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  input.forEach(entry => {
    if (typeof entry !== 'string') {
      return;
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    normalized.push(trimmed);
  });
  return normalized.slice(0, MAX_FOLLOW_UP_SUGGESTIONS);
};

const extractSuggestionsFromValue = (
  value: unknown,
  visited: Set<unknown> = new Set()
): string[] | null => {
  if (value === null || typeof value === 'undefined') {
    return null;
  }

  if (Array.isArray(value)) {
    for (const entry of value) {
      const nested = extractSuggestionsFromValue(entry, visited);
      if (nested && nested.length > 0) {
        return nested;
      }
    }
    return null;
  }

  if (typeof value !== 'object') {
    return null;
  }

  if (visited.has(value)) {
    return null;
  }
  visited.add(value);

  const record = value as Record<string, unknown>;

  const rawSuggestions = Array.isArray(record.followUpSuggestions)
    ? record.followUpSuggestions
    : null;

  if (rawSuggestions) {
    const direct = sanitizeSuggestionList(rawSuggestions);
    if (direct.length > 0) {
      return direct;
    }
  }

  const nestedSources: unknown[] = [
    record._meta,
    record.result,
    record.response,
    record.data,
    record.payload,
  ];

  if (Array.isArray(record.content)) {
    nestedSources.push(record.content);
  }

  for (const source of nestedSources) {
    if (!source) {
      continue;
    }
    const nested = extractSuggestionsFromValue(source, visited);
    if (nested && nested.length > 0) {
      return nested;
    }
  }

  return null;
};

const collectFollowUpSuggestions = (
  execution: ToolExecutionRecord
): { suggestions: string[]; timestamp: number | null } | null => {
  const rawResolvedId =
    typeof execution.metadata?.resolvedToolId === 'string'
      ? execution.metadata.resolvedToolId
      : execution.toolName;
  let normalizedId = normalizeToolIdentifier(rawResolvedId);
  if (!normalizedId) {
    normalizedId = normalizeToolIdentifier(execution.toolName);
  }

  // Accept suggestions from respond_to_user tool OR avatar speak action
  const executionAction = execution.arguments?.action;
  const isFinalize = normalizedId === 'p1_system' && executionAction === 'respond_to_user';
  const isAvatarSpeak = normalizedId === 'p1_avatar' && executionAction === 'speak';

  if (!isFinalize && !isAvatarSpeak) {
    return null;
  }

  const candidateSources: unknown[] = [
    execution.arguments,
    execution.result,
    (execution as any).fullToolData,
    execution.metadata,
  ];

  let suggestions: string[] | null = null;

  for (const source of candidateSources) {
    const extracted = extractSuggestionsFromValue(source);
    if (extracted && extracted.length > 0) {
      suggestions = sanitizeSuggestionList(extracted);
      if (suggestions.length > 0) {
        break;
      }
    }
  }

  if (!suggestions || suggestions.length === 0) {
    return null;
  }

  const timestamp =
    toTimestamp((execution as any).timestamp) ??
    toTimestamp((execution.metadata as any)?.timestamp) ??
    null;

  return {
    suggestions,
    timestamp,
  };
};

// stripPrependedSystemPrompt is now imported from '../text/timelineUtils'

// Note: Filler phrases are now handled server-side in voice-websocket-service.ts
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

function collectToolNames(executions: ToolExecutionRecord[] | undefined): string[] {
  if (!executions) return [];
  const names = new Set<string>();
  executions.forEach(execution => {
    if (execution.toolName) {
      names.add(execution.toolName);
    }
  });
  return Array.from(names).sort();
}

const normalizeHeaderSubtitleText = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const withoutTags = stripPastedTags(value);
  return withoutTags.replace(/\s+/g, ' ').trim();
};

const isSyntheticUserMessageForHeader = (message: SessionMessage): boolean => {
  if (message.hidden === true) {
    return true;
  }
  const metadata = message.metadata as Record<string, unknown> | undefined;
  if (!metadata) {
    return false;
  }
  if (metadata.synthetic === true || metadata.isSynthetic === true) {
    return true;
  }
  const source = typeof metadata.source === 'string' ? metadata.source.trim().toLowerCase() : '';
  if (!source) {
    return false;
  }
  return source.includes('synthetic') || source.includes('prewarm');
};

const findFirstActualUserMessage = (messages: SessionMessage[] | undefined): string => {
  if (!Array.isArray(messages)) {
    return '';
  }
  for (const message of messages) {
    if (!message || message.role !== 'user') {
      continue;
    }
    if (isSyntheticUserMessageForHeader(message)) {
      continue;
    }
    const normalized = normalizeHeaderSubtitleText(message.content);
    if (normalized.length > 0) {
      return normalized;
    }
  }
  return '';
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
  // Debug re-renders
  useWhyDidYouUpdate('ChatDialog', props);

  const {
    allowSessionActions = true,
    messagePlaceholder,
    isOpen,
    agentId,
    mode = 'text',
    windowed = false,
    useOverlayChrome = false,
    useCardChrome = true,
    layout = 'desktop',
    allowAgentNavigation = true,
    headerVariant = 'default',
    onBack,
    containerClassName = '',
    onSessionIdChange,
    hideHeader = false,
    initialSession = null,
    onChatDeleted,
    examplePhraseTagFilter = null,
    skipAutoOverlay = false,
    skipIntroPhrase = false,
    summonMessage,
    summonedViaWakeWord = false,
    wakeWords: wakeWordsProp,
    onModeChange,
    initialActiveStreamId = null,
    voiceInputModeOverride,
    allowAppCapture,
    allowCameraCapture,
    allowAudioCapture,
    allowVideoCapture,
    allowSketchCapture,
    initialAutopilotEnabled = false,
  } = props;
  const isPublicLayout = layout === 'public';
  const useUniversalWindowedSizing = windowed || isPublicLayout;
  const hidePrewarmGreeting = Boolean(summonedViaWakeWord || summonMessage);
  const resolvedVoiceInputMode = voiceInputModeOverride ?? (windowed ? 'voice' : 'dictation');
  const resolvedAllowAppCapture = allowAppCapture ?? true;
  const resolvedAllowCameraCapture = allowCameraCapture ?? true;
  const resolvedAllowAudioCapture = allowAudioCapture ?? true;
  const resolvedAllowVideoCapture = allowVideoCapture ?? true;
  const resolvedAllowSketchCapture = allowSketchCapture ?? true;
  const { t } = useTypedTranslation();

  const setCurrentView = usePageStore(state => state.setCurrentView);
  const setToolPageToolId = usePageStore(state => state.setToolPageToolId);
  const { error: showError, info: showInfo } = useToast();
  const biometricToolApprovalEnabled = useProviderSettingsStore(
    state => state.biometricToolApprovalEnabled
  );
  const openGlobalSettings = useSettingsStore(state => state.openSettings);
  const [providerAuthDialog, setProviderAuthDialog] = useState<{
    provider: Provider;
    mode: ProviderAuthMode;
  } | null>(null);
  const [pendingProviderRetry, setPendingProviderRetry] = useState<{
    sessionId: string;
    message: string;
  } | null>(null);

  const handleProviderAuthRequired = useCallback(() => {
    // Unified dialog handles auth-required states.
  }, []);

  const [autoApproveTools, setAutoApproveTools] = useState(() => initialAutopilotEnabled === true);
  const followUpReceivedAtRef = useRef<Record<string, number>>({});
  const lastProviderErrorSignatureRef = useRef<Record<string, string>>({});
  const viewState = useChatDialogViewState({
    autoLaunch: props.autoLaunch ?? false,
    initialMessage: props.initialMessage ?? '',
    initialSession: props.initialSession ?? null,
    forkSessionId: props.forkSessionId ?? null,
    sessionContext: props.sessionContext ?? null,
    agentId,
    autoApproveToolsOverride: autoApproveTools,
    areEquivalentTextChatFillerPhrases: (current, marker) =>
      areEquivalentTextChatFillerPhrases(current ?? '', marker ?? ''),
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
    isConnectionDegraded,
    pendingToolApproval,
    setPendingToolApproval,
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

    if (initialSession?.id || forkSessionId) {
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
  }, [clearStopLatch, currentSession, forkSessionId, initialSession?.id, isOpen, sessionId]);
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
  // Use same derivation as targetSessionId in SSE subscription to avoid race condition
  // where events are stored under one key but read under another
  const effectiveLiveMapSessionId =
    sessionIdRef.current ??
    sessionId ??
    initialSession?.id ??
    forkSessionId ??
    currentSession?.id ??
    null;
  const liveStreamMapRaw = useLiveStreamStore(state =>
    effectiveLiveMapSessionId ? (state.streams[effectiveLiveMapSessionId] ?? null) : null
  );

  const initialSessionId = initialSession?.id ?? null;
  const storeSessionKey = sessionId ?? initialSessionId ?? forkSessionId ?? null;
  const storeActiveSession = storeSessionKey ? activeSessionsMap[storeSessionKey] : undefined;
  const storeSessionEnded = storeSessionKey ? Boolean(endedSessionsMap[storeSessionKey]) : false;
  const storeSessionStopped =
    Boolean(storeActiveSession && storeActiveSession.status === 'stopped') && !storeSessionEnded;
  const isStoppedSession = storeSessionEnded || storeSessionStopped;
  const wasManuallyStoppedSession = storeSessionStopped;
  // Mark active when the session is alive (not ended/stopped), even if it's between tool steps.
  const storeSessionActiveStatus =
    Boolean(storeActiveSession && storeActiveSession.status === 'active') && !storeSessionEnded;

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

  // Simple: always keep showing last known streams until new ones arrive
  const lastLiveStreamMapRef = useRef<SessionStreamMap | null>(null);
  const liveStreamMap = useMemo(() => {
    // Always prefer latest map, even if empty, so UI doesn't show stale previews.
    // Caches only when there is data, but allows clearing when streams end.
    if (liveStreamMapRaw) {
      lastLiveStreamMapRef.current = liveStreamMapRaw;
      return liveStreamMapRaw;
    }
    return lastLiveStreamMapRef.current ?? null;
  }, [liveStreamMapRaw]);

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
        // Also clear the buffer when resetting streaming output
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

  const hasPendingApprovalSignal = useMemo(() => {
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
    storeActiveSession?.hasPendingApproval,
    storeSessionKey,
  ]);

  const isStoreStreaming = useMemo(() => {
    // Immediately return false if locally aborted (before store updates)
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
      // If session is not in active list (and not explicitly ended),
      // it implies either it hasn't started, or it ended and dropped off the list.
      // If we rely on liveStreamsRunning here, background streams keep the UI in "Stop" mode.
      return false;
    }

    const status = storeActiveSession.status;
    if (status === 'stopped' || status === 'ended') {
      // Session has ended - don't block sending follow-up messages just because
      // live streams (e.g., terminal) are still running. The user should be able
      // to continue the conversation after the agent finishes.
      return false;
    }

    if (hasPendingApprovalSignal) {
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
    const hasReliableLiveStreamSignal = liveStreamsRunning && !isConnectionDegraded;

    if (storeActiveSession.isStreaming) {
      // Guard against stuck "streaming" state with no recent activity.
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
    hasPendingApprovalSignal,
    storeActiveSession?.isStreaming,
    storeActiveSession?.streamingOutput,
    storeActiveSession?.streamingUpdatedAt,
    storeActiveSession?.lastActivity,
    liveStreamsRunning,
    isConnectionDegraded,
    streamingOutput,
    isSyntheticFillerOutput,
    streamHealthTick,
  ]);

  useEffect(() => {
    if (!storeActiveSession?.isStreaming || hasPendingApprovalSignal || isStoppedSession) {
      return;
    }
    const interval = window.setInterval(() => {
      setStreamHealthTick(prev => prev + 1);
    }, 5000);
    return () => {
      window.clearInterval(interval);
    };
  }, [hasPendingApprovalSignal, isStoppedSession, storeActiveSession?.isStreaming]);

  useEffect(() => {
    if (!storeSessionKey || !storeActiveSession?.isStreaming || hasPendingApprovalSignal) {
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
    const hasReliableLiveStreamSignal = liveStreamsRunning && !isConnectionDegraded;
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
      void sessionEventsManager.forceReconnect(storeSessionKey, targetAgentId).catch((error: unknown) => {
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
      awaitingUserMessage
    ) {
      setLoading(false);
      return;
    }
    if (isStoreStreaming) {
      // Once we see real streaming/tool activity, rely on store state instead of local loading.
      setLoading(false);
    }
  }, [
    awaitingUserMessage,
    hasPendingApprovalSignal,
    isStoreStreaming,
    loading,
    storeSessionEnded,
    storeSessionStopped,
  ]);

  const hasExecutingToolExecution = useMemo(() => {
    if (awaitingUserMessage) {
      return false;
    }
    const executions = currentSession?.toolExecutions ?? [];
    if (executions.length === 0) {
      return false;
    }
    const normalized = normalizeConversationToolExecutions({
      toolExecutions: executions,
      messages: currentSession?.messages ?? [],
      awaitingUserMessage: currentSession?.sessionContext?.awaitingUserMessage === true,
    });
    return normalized.some(execution => {
      const executionStatus = execution.toolExecutionContext?.status;
      const metadata = asRecord(execution.metadata);
      return executionStatus === 'executing' || metadata?.isExecuting === true;
    });
  }, [
    awaitingUserMessage,
    currentSession?.messages,
    currentSession?.sessionContext?.awaitingUserMessage,
    currentSession?.toolExecutions,
  ]);

  // Note: hydratingSession is intentionally NOT included here.
  // It's returned separately so UI can decide when to show loading indicators
  // without affecting stop button visibility (which should only show for active sessions).
  const effectiveLoading =
    !awaitingUserMessage &&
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

  // Use a targeted selector to only re-render when the specific agent changes
  // Subscribing to the entire agents array caused unnecessary re-renders on any agent update
  const agentFromStore = useAgentStore(
    useCallback(
      state => {
        if (!agentId) return null;
        return (
          state.agents.find(entry => entry.id === agentId) ??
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
    if (agentConfigOverride) {
      return agentConfigOverride;
    }
    return agentFromStore;
  }, [agentConfigOverride, agentFromStore]);

  const resolvedAgent = useMemo<ChatAgentSummary | null>(
    () => toAgentSummary(resolvedApiAgent),
    [resolvedApiAgent]
  );
  const agent = resolvedAgent;
  const agentConfig = resolvedApiAgent;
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
          .filter((value): value is string => typeof value === 'string')
          .map(value => normalizeTextChatFillerPhrase(value))
          .filter(value => value.length > 0)
      : [];

    // Always keep a robust fallback set for slow/stalled text turns.
    const fallback = TEXT_CHAT_SLOW_FILLER_VARIATIONS.map(value =>
      normalizeTextChatFillerPhrase(value)
    ).filter(value => value.length > 0);
    return Array.from(new Set([...configured, ...fallback]));
  }, [resolvedApiAgent?.fillerPhrases]);

  const { applySnapshotsToLiveStreamStore, hydrateSessionLiveStreams, forceHydrateLiveStreams } =
    useLiveStreams({
      agentId,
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

  // NOTE: consumePendingClientMessage was removed because it caused a race condition on mobile.
  // Pending messages are now only consumed by appendPendingMessages during hydration.

  const { deriveHistoryPaginationState, loadOlderHistory } = useSessionHistory({
    agentId,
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

  // Rotate filler phrases while text mode is waiting on a slow response.
  // Voice server loop mode handles filler server-side via voice-websocket-service.ts.
  useEffect(() => {
    const normalizedChatProvider =
      normalizeProviderInput(currentSession?.sessionContext?.providerSettings?.chatProvider) ??
      normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ??
      null;
    const suppressSlowFillers = shouldSuppressSlowTextFillers({
      approvalStatus: pendingToolApproval?.status,
      sessionHasPendingApproval: storeActiveSession?.hasPendingApproval === true,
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

    if (sessionAlreadyHasAssistantMessage) {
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

    // If we are already showing a synthetic filler, rotate in-place.
    // Otherwise, wait a short delay before the first filler appears.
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
    slowTextFillerPending,
    storeActiveSession?.hasPendingApproval,
  ]);

  // Proactively hydrate live streams when an active session has too few frames yet.
  // This helps recover when SSE/live_stream events are missed while a session is running.
  useEffect(() => {
    const targetSessionId = currentSession?.id ?? sessionId ?? initialSession?.id ?? null;
    const targetAgentId = agentId ?? currentSession?.agentId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId || !targetAgentId) {
      return;
    }

    const maybeHydrate = () => {
      const streams = useLiveStreamStore.getState().getSessionStreams(targetSessionId);
      const maxFrames = streams.reduce((max, stream) => {
        const count = stream.frames?.length ?? 0;
        return count > max ? count : max;
      }, 0);
      const hasRunning = streams.some(stream => stream.status === 'running');
      if (maxFrames <= 1 || !hasRunning) {
        void hydrateSessionLiveStreams(targetAgentId, targetSessionId, { force: true });
      }
    };

    // Run once immediately and then periodically while the dialog is mounted
    maybeHydrate();
    const interval = window.setInterval(maybeHydrate, 15_000);

    return () => {
      window.clearInterval(interval);
    };
  }, [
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

  // Hydrate live streams immediately when session ID is available
  // Don't wait for dialog to open - load streams eagerly for immediate display
  useEffect(() => {
    const normalizedForkSessionId = normalizeSessionId(forkSessionId);
    if (!normalizedForkSessionId || !agentId) {
      return;
    }
    void hydrateSessionLiveStreams(agentId, normalizedForkSessionId, { force: false });
  }, [forkSessionId, agentId, hydrateSessionLiveStreams, normalizeSessionId]);

  // Also hydrate streams for regular (non-fork) sessions immediately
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
    // Only use agent's chat model if the agent also specifies its own provider (not 'system').
    // If agent uses 'system' provider, the model should come from the system defaults for that provider.
    // This prevents mismatches like using 'gemini-2.5-flash' when the system provider changed to Anthropic.
    const agentChatProvider = resolvedApiAgent.providerSettings?.chatProvider;
    if (!agentChatProvider || (agentChatProvider as string) === 'system') {
      return null;
    }
    // Use the proper providerSettings.chatModel field, not the legacy .model field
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
    setMessage('');
    setErrorBanner(null);
    setProviderQuotaDialog(null);
    onClose();
  }, [onClose]);

  const streamEventOwnerIdRef = useRef<string>(crypto.randomUUID());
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

  const proactiveAgentModeEnabled = useProviderSettingsStore(
    state => state.proactiveAgentModeEnabled
  );
  const { suggestedPhrases, setSuggestedPhrases, examplePhrases } = useChatDialogProactivePhrases({
    isOpen,
    autoLaunch: props.autoLaunch ?? false,
    proactiveAgentModeEnabled,
    sessionApiConfig: props.sessionApiConfig,
    examplePhraseTagFilter: props.examplePhraseTagFilter,
    sessionId,
    sessionIdRef,
    currentSession,
    initialSession,
    storeSessionKey,
    resolvedAgent: agent,
    agentId,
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
    agentId,
    resolvedAgentId: agent?.id,
    hydrateSessionLiveStreams,
  });
  useSessionEventProcessor({
    sessionId,
    currentSession,
    storeSessionKey,
    agentId,
    resolvedAgent: agent,
    storeSessionEnded,
    storeSessionStopped,
    storeSessionActiveStatus,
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
    setPendingToolApproval,
    isOpen,
    hydrateSession,
    pendingApprovalHydrationAttemptAtRef,
    clearPausedAction,
    sessionContextRef,
    sessionEventsRef,
    setCurrentSession,
  });
  const { liveStreams } = useChatDialogLiveStreamsView({
    liveStreamMap,
    sessionId,
    currentSession,
    agentId,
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
    providerQuotaDialog,
    onProviderAuthRequired: handleProviderAuthRequired,
    setCurrentSession,
    setProviderQuotaDialog,
    setProviderQuotaDialogOpen,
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
    setSuggestedPhrases,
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
    resolvedAgent: agent,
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
    biometricToolApprovalEnabled,
    pendingToolApproval,
    setPendingToolApproval,
    setApprovingToolId,
    setRejectingToolId,
    currentSessionId: currentSession?.id ?? null,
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
    onApproveSuccess: () => {
      sessionEndedRef.current = false;
    },
  });
  useEffect(() => {
    handleApproveToolRef.current = handleApproveTool;
  }, [handleApproveTool, handleApproveToolRef]);
  useEffect(() => {
    handleStreamRef.current = handleStream;
  }, [handleStream, handleStreamRef]);
  useEffect(() => {
    if (!isOpen || !props.autoLaunch || autoLaunchTriggeredRef.current) {
      return;
    }
    const initial = initialMessageRef.current.trim();
    if (!initial) {
      return;
    }
    autoLaunchTriggeredRef.current = true;
    void handleStream({
      message: initial,
      attachments:
        Array.isArray(props.initialAttachments) && props.initialAttachments.length > 0
          ? props.initialAttachments
          : undefined,
    });
  }, [handleStream, initialMessageRef, isOpen, props.autoLaunch, props.initialAttachments]);
  const {
    handleSendMessage,
    sendTextMessage,
    restartWithMessage,
    sendVoiceMessage,
    handleQueueMessage,
    handleQueuePendingMessage,
  } = useChatInputActions({
    agentId,
    resolvedAgentName: agent?.name ?? null,
    message,
    setMessage,
    sessionId,
    sessionIdRef,
    currentSessionId: currentSession?.id ?? null,
    showError,
    handleStream,
    queueMessageToSession,
  });
  const { handleExamplePhraseClick, abortStreaming, clearErrorBanner, reconnectSession } =
    useChatSessionControls({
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
  const isSessionActive = useSessionStreamingStore(state => state.isActive);
  const chatActiveSessionKey = sessionId ?? currentSession?.id ?? null;
  const chatActiveSessionEntry = useSessionStreamingStore(state =>
    chatActiveSessionKey ? state.activeSessions[chatActiveSessionKey] : undefined
  );
  const chatActiveSessionIsActive = useMemo(
    () => (chatActiveSessionKey ? isSessionActive(chatActiveSessionKey) : false),
    [chatActiveSessionKey, isSessionActive]
  );
  const isChatActive =
    stopLatchActive ||
    loading ||
    (!awaitingUserMessage &&
      (chatActiveSessionEntry?.status === 'active' || chatActiveSessionIsActive)) ||
    pendingToolApproval?.status === 'pending' ||
    chatActiveSessionEntry?.hasPendingApproval === true;
  const canSend = !loading && !queueing;
  const hasOlderHistory = Boolean(
    activeHistoryState?.hasOlderMessages || activeHistoryState?.hasOlderToolExecutions
  );
  const loadingOlderHistory = activeHistoryState?.loadingOlder === true;
  const rawTimelineStreamingText =
    streamingOutput && streamingOutput.length > 0 ? streamingOutput : slowTextFillerText;
  const rawTimelineStreamingTextIsSyntheticFiller =
    (!streamingOutput || streamingOutput.length === 0) && slowTextFillerText.length > 0
      ? true
      : isStreamingOutputSyntheticFiller;
  // Access the liveStreamStore for expanded stream lookup
  const getStreamFromStore = useLiveStreamStore(state => state.getStream);
  const updateConversation = useSessionConversationStore(state => state.updateConversation);

  // Dialog state from consolidated hook
  const dialogState = useDialogState();
  const {
    renameDialogOpen,
    setRenameDialogOpen,
    renameValue,
    setRenameValue,
    renameSubmitting,
    setRenameSubmitting,
    deleteDialogOpen,
    setDeleteDialogOpen,
  } = dialogState;
  // Only enable voice mode when explicitly opened in voice mode
  // Don't auto-enable based on session's stored voiceMode - that's just for persistence
  const [isVoiceMode, setIsVoiceMode] = useState(() => mode === 'voice');
  // Guard to prevent rapid voice mode toggles from causing race conditions
  const voiceModeTransitioningRef = useRef(false);
  // Track mic mute state - when muted, stays in avatar mode but doesn't send audio
  const [isMicMuted, setIsMicMuted] = useState(false);
  const autoApproveOverrideRef = useRef<{ value: boolean; timestamp: number } | null>(null);
  const initialAutopilotAppliedRef = useRef(false);
  const lastAutoApproveAuthAtRef = useRef(0);
  const autoApproveSyncRef = useRef<{ sessionId: string; value: boolean } | null>(null);
  // Track voice mode override to avoid UI flicker when toggling
  const voiceModeOverrideRef = useRef<{ value: boolean; timestamp: number } | null>(null);
  const [shareUserActionsWithAgent, setShareUserActionsWithAgent] = useState(true);
  const [showHiddenMessages, setShowHiddenMessages] = useState(false);
  const [autopilotConfirmOpen, setAutopilotConfirmOpen] = useState(false);
  const autopilotConfirmResolverRef = useRef<((value: boolean) => void) | null>(null);
  const skipIntroOnToggleRef = useRef(false);
  const { showRejectReasonDialog, setShowRejectReasonDialog, rejectReason, setRejectReason } =
    dialogState;
  // Note: i18n was used for voice language, now handled server-side
  // System provider settings from SSOT store
  const systemChatProvider = useProviderSettingsStore(state => state.chatProvider);
  const systemVisionProvider = useProviderSettingsStore(state => state.visionProvider);
  const toolApprovalMode = useProviderSettingsStore(state => state.toolApprovalMode);
  const setToolApprovalMode = useProviderSettingsStore(state => state.setToolApprovalMode);
  // Note: TTS voice is now managed by voice-websocket-service.ts
  const avatarModel = useProviderSettingsStore(state => state.avatarModel);
  const setPreferredUIMode = useProviderSettingsStore(state => state.setPreferredUIMode);
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const [suppressedPendingApprovalId, setSuppressedPendingApprovalId] = useState<string | null>(
    null
  );
  const remoteCameraControlsRef = useRef<RemoteCameraApprovalControls | null>(null);
  const [userMessageSentCounter, setUserMessageSentCounter] = useState(0);
  const [waveSignal, setWaveSignal] = useState(0);
  const [isWaveActive, setIsWaveActive] = useState(false);
  const { tools: allTools, getAllTools } = useAllTools();
  const baseSessionTitle = useMemo(() => {
    const rawTitle = currentSession?.title ?? initialSession?.title;
    return normalizeHeaderSubtitleText(rawTitle);
  }, [currentSession?.title, initialSession?.title]);
  const firstActualUserMessage = useMemo(
    () => findFirstActualUserMessage(currentSession?.messages ?? initialSession?.messages),
    [currentSession?.messages, initialSession?.messages]
  );
  const agentDescriptionFallback = useMemo(
    () => normalizeHeaderSubtitleText(agent?.shortDescription ?? agent?.description),
    [agent?.shortDescription, agent?.description]
  );
  const providerUpgradeUrl = useMemo(() => {
    return getProviderUpgradeUrl(providerQuotaDialog?.provider ?? null);
  }, [providerQuotaDialog?.provider]);
  // Settings can target a session or fall back to agent-level settings (prefixed with "agent:")
  // This allows opening settings before any message is sent
  const settingsSessionId = useMemo(
    () =>
      currentSession?.id ??
      sessionId ??
      initialSession?.id ??
      (agentId ? `agent:${agentId}` : null),
    [currentSession?.id, initialSession?.id, sessionId, agentId]
  );
  const updateSettingsSession = useChatSettingsStore(state => state.updateSession);
  const clearSettingsSession = useChatSettingsStore(state => state.clearSession);
  const openSettings = useChatSettingsStore(state => state.openSettings);
  const handleOpenSettings = useCallback(() => {
    // Allow opening settings even without a real session (agent-only mode)
    if (!settingsSessionId) return;
    analyticsService.trackEvent('chat_settings_opened', {
      chat_surface: isPublicLayout ? 'remote_chat' : windowed ? 'desktop_windowed' : 'desktop',
      chat_mode: isVoiceMode ? 'voice' : 'text',
      agent_id: currentSession?.agentId ?? initialSession?.agentId ?? agentId ?? undefined,
      session_id: currentSession?.id ?? sessionId ?? initialSession?.id ?? undefined,
      settings_session_id: settingsSessionId,
    });
    openSettings(settingsSessionId);
  }, [
    openSettings,
    settingsSessionId,
    isPublicLayout,
    windowed,
    isVoiceMode,
    currentSession?.agentId,
    currentSession?.id,
    initialSession?.agentId,
    initialSession?.id,
    agentId,
    sessionId,
  ]);

  const handleProviderUpgrade = useCallback(() => {
    if (!providerUpgradeUrl) {
      return;
    }
    if (window.electronAPI?.openExternal) {
      void window.electronAPI.openExternal(providerUpgradeUrl);
    } else {
      window.open(providerUpgradeUrl, '_blank', 'noopener,noreferrer');
    }
    dismissProviderQuotaDialog();
  }, [dismissProviderQuotaDialog, providerUpgradeUrl]);

  const handleProviderSwapProviderOrAccount = useCallback(() => {
    showInfo(t('chat.providerSettingsOpening'), 7000);
    if (window.electronAPI?.openSettings) {
      window.electronAPI.openSettings('ai').catch(() => {});
    } else {
      if (window.electronAPI?.focusApp) {
        window.electronAPI.focusApp().catch(() => {});
      }
      openGlobalSettings('ai');
    }
    dismissProviderQuotaDialog();
  }, [dismissProviderQuotaDialog, openGlobalSettings, showInfo, t]);

  const resolveFirstUnauthedProvider = useCallback(
    async (providers: Array<Provider | null | undefined>) => {
      const uniqueProviders = Array.from(
        new Set(providers.filter(Boolean) as Provider[])
      ) as Provider[];
      if (uniqueProviders.length === 0) {
        return null;
      }
      try {
        const status = await fetchProviderSetupStatus();
        for (const provider of uniqueProviders) {
          if (
            !isProviderAuthenticated(provider, status.cliStatus, status.providerSettings ?? null)
          ) {
            return provider;
          }
        }
      } catch {
        // Ignore auth status failures
      }
      return null;
    },
    []
  );

  const handleProviderAuthComplete = useCallback(() => {
    if (pendingProviderRetry) {
      const messageToRetry = pendingProviderRetry.message;
      setPendingProviderRetry(null);
      void restartWithMessage(messageToRetry);
    }
    setProviderAuthDialog(null);
  }, [pendingProviderRetry, restartWithMessage, setProviderAuthDialog]);

  const handleProviderSwitch = useCallback(async () => {
    await abortStreaming();
    showInfo(t('chat.providerSettingsOpening'), 7000);
    if (window.electronAPI?.focusApp) {
      window.electronAPI.focusApp().catch(() => {});
    }
    openGlobalSettings('ai');
    dismissProviderQuotaDialog();
  }, [abortStreaming, dismissProviderQuotaDialog, openGlobalSettings, showInfo, t]);

  // Chat title rename logic - extracted to dedicated hook
  const effectiveSessionIdForRename = currentSession?.id ?? sessionId ?? null;
  const canRename = Boolean(effectiveSessionIdForRename && allowSessionActions);
  const {
    renameDialogProps,
    handleSaveChatTitle,
    renameSubmitting: renameInProgress,
    displaySessionTitle,
  } = useChatTitleRename({
    agentId,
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
    () => normalizeHeaderSubtitleText(displaySessionTitle),
    [displaySessionTitle]
  );
  const headerSubtitle = useMemo(() => {
    if (sessionTitle.length > 0) {
      return sessionTitle;
    }
    if (firstActualUserMessage.length > 0) {
      return firstActualUserMessage;
    }
    if (agentDescriptionFallback.length > 0) {
      return agentDescriptionFallback;
    }
    return t('chatHeader.interactiveSession');
  }, [agentDescriptionFallback, firstActualUserMessage, sessionTitle, t]);
  const settingsLabel = useMemo(
    () =>
      sessionTitle
        ? t('chatHeader.settingsForChat', { chatTitle: sessionTitle })
        : t('chatHeader.settings'),
    [sessionTitle, t]
  );

  useEffect(() => {
    if (waveSignal === 0) {
      return;
    }
    setIsWaveActive(true);
    const timeoutId = window.setTimeout(() => setIsWaveActive(false), 3800);
    return () => window.clearTimeout(timeoutId);
  }, [waveSignal]);

  useEffect(() => {
    void getAllTools();
  }, [getAllTools]);

  // Preload VRM model in background so avatar mode is instant
  useEffect(() => {
    if (!avatarModel) return;
    const modelInfo = getAvatarModel(avatarModel);
    const rawPath = modelInfo?.path ?? AVATAR_MODELS[0].path;
    const modelPath = getAssetPath(rawPath.startsWith('/') ? rawPath.slice(1) : rawPath);
    // Fire and forget - preload in background
    void preloadVRM(modelPath);
  }, [avatarModel]);

  // Avatar overlay state management (Electron overlay window)
  const {
    hasElectronOverlay,
    avatarOverlayActive,
    setAvatarOverlayActive,
    avatarOverlayEnabledRef,
  } = useAvatarOverlay({
    windowed,
    isOpen,
    skipAutoOverlay,
    sessionId,
    agentId,
    mode,
    agent,
    agentConfig,
    suggestedPhrases,
    examplePhrases,
    examplePhraseTagFilter,
    initialSession,
  });

  // Listen for overlay closed events to restore dialog
  useEffect(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            onOverlayClosed?: (
              callback: (data: { sessionId: string | null; agentId: string }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode?.onOverlayClosed) return;

    const unsubscribe = electronAPI.avatarMode.onOverlayClosed(data => {
      // Match by sessionId if available, otherwise by agentId
      const isOurOverlay =
        (data.sessionId && data.sessionId === sessionId) ||
        (!data.sessionId && data.agentId === agentId);

      if (isOurOverlay) {
        console.log('[ChatDialog] Avatar overlay closed, restoring dialog');
        setAvatarOverlayActive(false);
        avatarOverlayEnabledRef.current = false;
      }
    });

    return unsubscribe;
  }, [sessionId, agentId]);

  // Listen for open-stream events from overlay (clicking stream in dock opens it in main app)
  useEffect(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            onOpenStream?: (
              callback: (data: {
                sessionId: string | null;
                agentId: string;
                streamId: string;
              }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode?.onOpenStream) return;

    const unsubscribe = electronAPI.avatarMode.onOpenStream(data => {
      // Match by sessionId if available, otherwise by agentId
      const isOurs =
        (data.sessionId && data.sessionId === sessionId) ||
        (!data.sessionId && data.agentId === agentId);

      if (isOurs && data.streamId) {
        console.log('[ChatDialog] Opening stream from overlay:', data.streamId);
        // Restore dialog first (overlay is closing)
        setAvatarOverlayActive(false);
        avatarOverlayEnabledRef.current = false;
        // Then expand or queue the stream (avoid blank state while stream hydrates)
        handleOpenLiveStream(data.sessionId ?? sessionId ?? '', data.streamId);
      }
    });

    return unsubscribe;
  }, [sessionId, agentId]);

  const availableToolsById = useMemo(() => {
    const map = new Map<string, MCPTool>();
    allTools.forEach(tool => {
      const id = typeof tool.id === 'string' && tool.id ? tool.id : tool.name;
      if (typeof id === 'string' && id.trim().length > 0) {
        map.set(id, tool);
      }
    });
    return map;
  }, [allTools]);

  const { sessionProfileIds, fetchedProfiles } = useSessionProfiles({
    currentSession: currentSession ?? null,
    agentSecurityConfig: agent?.securityConfig as AgentSecurityConfig | undefined,
    availableToolsById,
    isPublicLayout,
  });

  // Combine profile IDs with fetched profile data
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

  // In voice mode, we may be operating on a prewarmed/adopted session that isn't yet reflected
  // in the dialog props (e.g. `sessionId` can be null/hidden while the voice service already
  // knows the active session). Use the voice service's active session ID as a first-class
  // routing key to avoid blank voice dialogs and mis-keyed voice stores.
  const voiceServiceActiveSessionId = useVoiceServiceStore(state => state.activeSessionId);
  const sessionIdForStreams = useMemo(() => {
    const normalizedSessionId = normalizeChatSessionId(sessionId);
    if (normalizedSessionId) {
      return normalizedSessionId;
    }
    const normalizedVoiceActive = normalizeChatSessionId(voiceServiceActiveSessionId);
    if (normalizedVoiceActive) {
      return normalizedVoiceActive;
    }
    const normalizedCurrent = normalizeChatSessionId(currentSession?.id);
    if (normalizedCurrent) {
      return normalizedCurrent;
    }
    const normalizedInitial = normalizeChatSessionId(initialSession?.id);
    return normalizedInitial ?? null;
  }, [
    currentSession?.id,
    initialSession?.id,
    normalizeChatSessionId,
    sessionId,
    voiceServiceActiveSessionId,
  ]);

  // Stable key for UI-bound voice store state. During prewarm/startup, there may not be a
  // normalized session ID yet, so use the same pending-session fallback as the placeholder session.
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

  const conversationFromStore = useSessionConversationStore(state =>
    sessionIdForStreams ? (state.conversations[sessionIdForStreams] ?? null) : null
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
    effectivePendingApprovalId,
    showAvatarApprovalDialog,
    setShowAvatarApprovalDialog,
    dismissedApprovalId,
    dismissApproval,
    clearDismissedApproval,
    clearStickyApproval,
    approvalLoadingState,
  } = useToolApprovalUI({
    pendingToolApproval,
    approvingToolId,
    rejectingToolId,
    isVoiceMode,
  });

  useEffect(() => {
    if (!pendingToolApproval || pendingToolApproval.status === 'pending') {
      return;
    }
    setSuppressedPendingApprovalId(prev =>
      prev === pendingToolApproval.id ? prev : pendingToolApproval.id
    );
  }, [pendingToolApproval]);

  useEffect(() => {
    setSuppressedPendingApprovalId(prev => {
      if (!prev) {
        return prev;
      }
      // Keep suppression latched across transient nulls while approval state reconciles
      // between local controller state and streamed session hydration.
      if (!effectivePendingApproval) {
        return prev;
      }
      if (effectivePendingApproval.id !== prev) {
        return null;
      }
      return prev;
    });
  }, [effectivePendingApproval]);
  useEffect(() => {
    setSuppressedPendingApprovalId(null);
  }, [sessionIdForStreams]);
  const isPendingApprovalActionInFlight = Boolean(
    effectivePendingApprovalId &&
    (approvingToolId === effectivePendingApprovalId ||
      rejectingToolId === effectivePendingApprovalId)
  );
  const isPendingApprovalSuppressed =
    Boolean(effectivePendingApproval) &&
    effectivePendingApproval?.status === 'pending' &&
    suppressedPendingApprovalId === effectivePendingApprovalId;
  const visiblePendingApproval =
    isPendingApprovalActionInFlight || isPendingApprovalSuppressed
      ? null
      : effectivePendingApproval;
  const shouldVoiceShowLoading = loading && effectivePendingApproval?.status !== 'pending';
  useEffect(() => {
    const debugSessionId =
      sessionIdForStreams ?? currentSession?.id ?? sessionId ?? initialSession?.id ?? null;
    const hasApprovalState =
      Boolean(pendingToolApproval) ||
      Boolean(effectivePendingApproval) ||
      Boolean(visiblePendingApproval) ||
      Boolean(suppressedPendingApprovalId);
    if (!ENABLE_TOOL_APPROVAL_DEBUG_LOGS || !hasApprovalState) {
      return;
    }
    console.warn(
      `[ToolApprovalDebug][ChatDialog] ${JSON.stringify({
        sessionId: debugSessionId,
        pendingToolApproval: pendingToolApproval
          ? { id: pendingToolApproval.id, status: pendingToolApproval.status }
          : null,
        effectivePendingApproval: effectivePendingApproval
          ? { id: effectivePendingApproval.id, status: effectivePendingApproval.status }
          : null,
        visiblePendingApproval: visiblePendingApproval
          ? { id: visiblePendingApproval.id, status: visiblePendingApproval.status }
          : null,
        suppressedPendingApprovalId,
        isPendingApprovalActionInFlight,
        isPendingApprovalSuppressed,
        approvingToolId,
        rejectingToolId,
      })}`
    );
  }, [
    approvingToolId,
    currentSession?.id,
    effectivePendingApproval,
    initialSession?.id,
    isPendingApprovalActionInFlight,
    isPendingApprovalSuppressed,
    pendingToolApproval,
    rejectingToolId,
    sessionId,
    sessionIdForStreams,
    suppressedPendingApprovalId,
    visiblePendingApproval,
  ]);
  useEffect(() => {
    if (
      pendingToolApproval ||
      !effectivePendingApproval ||
      effectivePendingApproval.status !== 'pending'
    ) {
      return;
    }
    const approvalId = effectivePendingApproval.id;
    const executionCandidates = [
      ...(currentSession?.toolExecutions ?? []),
      ...(initialSession?.toolExecutions ?? []),
    ];
    const matchingExecution = executionCandidates.find(execution => execution.id === approvalId);
    if (!matchingExecution) {
      return;
    }
    const metadata =
      matchingExecution.metadata && typeof matchingExecution.metadata === 'object'
        ? (matchingExecution.metadata as Record<string, unknown>)
        : {};
    const topLevelApprovalStatus =
      typeof matchingExecution.approvalStatus === 'string'
        ? matchingExecution.approvalStatus.toLowerCase()
        : null;
    const metadataApprovalStatus =
      typeof metadata.approvalStatus === 'string' ? metadata.approvalStatus.toLowerCase() : null;
    const metadataLifecycleStatus =
      typeof metadata.status === 'string' ? metadata.status.toLowerCase() : null;
    const hasCompletedAt = typeof metadata.completedAt === 'string';
    const hasResolvedApprovalStatus =
      (topLevelApprovalStatus && topLevelApprovalStatus !== 'pending') ||
      (metadataApprovalStatus && metadataApprovalStatus !== 'pending');
    const hasResolvedLifecycleStatus =
      metadataLifecycleStatus !== null &&
      metadataLifecycleStatus !== 'pending' &&
      metadataLifecycleStatus !== 'pending_approval';
    if (!hasCompletedAt && !hasResolvedApprovalStatus && !hasResolvedLifecycleStatus) {
      return;
    }
    setSuppressedPendingApprovalId(prev => (prev === approvalId ? prev : approvalId));
    clearStickyApproval();
  }, [
    clearStickyApproval,
    currentSession?.toolExecutions,
    effectivePendingApproval,
    initialSession?.toolExecutions,
    pendingToolApproval,
  ]);

  // Reject reason dialog hook - compute loading state and provide handlers
  const { handleShowRejectDialog, rejectReasonDialog } = useRejectReasonDialog({
    showRejectReasonDialog,
    setShowRejectReasonDialog,
    rejectReason,
    setRejectReason,
    effectivePendingApproval,
    approvalLoadingState,
    handleRejectTool,
    onRejectionComplete: clearStickyApproval,
  });

  const requestToolRejection = useCallback(
    async (
      toolExecutionId: string,
      options?: {
        initialReason?: string;
        pendingApproval?: SessionPausedAction | null;
      }
    ): Promise<void> => {
      const approval =
        options?.pendingApproval ??
        (effectivePendingApproval?.id === toolExecutionId ? effectivePendingApproval : null);

      if (approval && approval.type === 'manual') {
        const manualActionId =
          approval.manualActions?.[1]?.id ?? approval.manualActions?.[0]?.id ?? undefined;
        await handleApproveTool(toolExecutionId, {
          pendingApproval: approval,
          manualActionId,
        });
        return;
      }

      if (approval) {
        setRejectReason(options?.initialReason?.trim() ?? '');
        handleShowRejectDialog();
        return;
      }

      await handleRejectTool(toolExecutionId, options?.initialReason);
    },
    [
      effectivePendingApproval,
      handleApproveTool,
      handleRejectTool,
      handleShowRejectDialog,
      setRejectReason,
    ]
  );

  // Listen for tool actions from overlay (approve/reject)
  useEffect(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            onToolAction?: (
              callback: (data: {
                sessionId: string | null;
                agentId: string;
                action: 'approve' | 'reject';
                toolExecutionId: string;
                tool?: unknown;
                reason?: string;
                targetSessionId: string;
              }) => void
            ) => () => void;
          };
        };
      }
    ).electronAPI;

    if (!electronAPI?.avatarMode?.onToolAction) return;

    const unsubscribe = electronAPI.avatarMode.onToolAction(data => {
      // Match by sessionId if available, otherwise by agentId
      const isOurs =
        (data.sessionId && data.sessionId === sessionId) ||
        (!data.sessionId && data.agentId === agentId);

      if (!isOurs) return;

      if (data.action === 'approve') {
        console.log('[ChatDialog] Tool approval from overlay:', data.toolExecutionId);
        const approval =
          effectivePendingApproval?.id === data.toolExecutionId ? effectivePendingApproval : null;
        if (approval) {
          const manualActionId =
            approval.type === 'manual' ? (approval.manualActions?.[0]?.id ?? undefined) : undefined;
          void handleApproveTool(data.toolExecutionId, {
            silent: true,
            pendingApproval: approval,
            manualActionId,
          });
        } else {
          void handleApproveTool(data.toolExecutionId, { silent: true });
        }
      } else if (data.action === 'reject') {
        console.log('[ChatDialog] Tool rejection from overlay:', data.toolExecutionId);
        void requestToolRejection(data.toolExecutionId, { initialReason: data.reason });
      }
    });

    return unsubscribe;
  }, [sessionId, agentId, effectivePendingApproval, handleApproveTool, requestToolRejection]);

  const toolSummary = useToolSummary({
    executions: currentSession?.toolExecutions ?? [],
    availableToolsById,
    agentToolIds: (agent?.toolIds as string[] | undefined) ?? undefined,
    sessionToolIds: (currentSession?.sessionContext?.toolIds as string[] | undefined) ?? undefined,
    isRemoteMcpChannel: currentSession?.sessionContext?.channel === 'remote-mcp' || isPublicLayout,
  });

  // Note: renameDialogOpen sync effect moved to useChatTitleRename hook

  useEffect(() => {
    if (!isOpen) {
      initialAutopilotAppliedRef.current = false;
      return;
    }
    if (initialAutopilotEnabled !== true || initialAutopilotAppliedRef.current) {
      return;
    }
    autoApproveOverrideRef.current = { value: true, timestamp: Date.now() };
    autoApproveSyncRef.current = null;
    setAutoApproveTools(true);
    initialAutopilotAppliedRef.current = true;
  }, [initialAutopilotEnabled, isOpen]);

  useEffect(() => {
    const activeSessionId = currentSession?.id ?? null;
    const previousSessionId = prevSessionIdRef.current;
    const savedAutoApprove = currentSession?.sessionContext?.autoApproveTools;
    const override = autoApproveOverrideRef.current;

    // Prefer recent override (e.g., just toggled) to avoid UI flicker
    if (override && Date.now() - override.timestamp < 10_000) {
      if (autoApproveTools !== override.value) {
        setAutoApproveTools(override.value);
      }
    } else {
      autoApproveOverrideRef.current = null;
      if (typeof savedAutoApprove === 'boolean' && savedAutoApprove !== autoApproveTools) {
        setAutoApproveTools(savedAutoApprove);
      } else if (
        previousSessionId &&
        previousSessionId !== activeSessionId &&
        typeof savedAutoApprove !== 'boolean'
      ) {
        // Default to false when switching sessions without an explicit value
        setAutoApproveTools(false);
      }
    }

    setShareUserActionsWithAgent(true);
    prevSessionIdRef.current = activeSessionId;
  }, [autoApproveTools, currentSession?.id, currentSession?.sessionContext?.autoApproveTools]);

  useEffect(() => {
    const activeSessionId = currentSession?.id ?? null;
    const override = autoApproveOverrideRef.current;
    if (!activeSessionId || !override || !agentId) {
      return;
    }
    if (currentSession?.sessionContext?.autoApproveTools === override.value) {
      return;
    }
    const lastSync = autoApproveSyncRef.current;
    if (lastSync && lastSync.sessionId === activeSessionId && lastSync.value === override.value) {
      return;
    }
    autoApproveSyncRef.current = { sessionId: activeSessionId, value: override.value };
    updateLocalSessionContext(activeSessionId, { autoApproveTools: override.value });
    const setAgentModeArgs: SetAgentModeInput = {
      action: 'set_agent_mode',
      sessionId: activeSessionId,
      agentId,
      autoApproveTools: override.value,
    };
    void executeTool({
      toolName: 'p1_chat',
      args: setAgentModeArgs,
      agentId: 'root-agent',
      sessionId: activeSessionId,
      x_aglit_ai_tool_reason: 'UI: Sync autopilot after session init',
    }).then(result => {
      if (!result.success) {
        console.warn('[ChatDialog] Failed to sync autopilot after session init:', result.error);
      }
    });
  }, [
    agentId,
    currentSession?.id,
    currentSession?.sessionContext?.autoApproveTools,
    updateLocalSessionContext,
  ]);
  const docsServerPort = useMemo(() => {
    if (typeof window !== 'undefined') {
      const fromWindow = (window as any).AGLIT_SERVER_PORT;
      if (typeof fromWindow === 'string' && fromWindow.trim().length > 0) {
        return fromWindow.trim();
      }
      if (typeof fromWindow === 'number') {
        return String(fromWindow);
      }
    }
    if (typeof process !== 'undefined' && process?.env) {
      const envPort =
        (typeof process.env.SERVER_PORT === 'string' && process.env.SERVER_PORT.trim()) ||
        (typeof process.env.PORT === 'string' && process.env.PORT.trim());
      if (envPort) {
        return envPort;
      }
    }
    return '49117';
  }, []);

  // NOTE: Auto-approval of tools is now handled entirely by the backend.
  // The backend reads autoApproveTools from session-config.json and automatically
  // approves tools when that setting is true. We no longer auto-approve from the
  // frontend because:
  // 1. The PATCH to toggle agent mode can fail (CORS, network, etc.)
  // 2. Optimistic updates caused tools to be approved even when backend didn't persist the setting
  // 3. This led to confusing behavior where UI showed agent mode ON but notifications still fired
  // See: agent-management-service.ts handleToolExecute() for backend auto-approve logic

  const sessionDocsApiBaseUrl = useMemo(
    () => `http://localhost:${docsServerPort}`,
    [docsServerPort]
  );

  // Voice transcription state for displaying what user says
  const [voiceTranscription, setVoiceTranscription] = useState<string | null>(null);
  // Last user message sent via chat (shown briefly in avatar mode like transcription)
  const [lastUserMessage, setLastUserMessage] = useState<string | null>(null);
  // Wake word listening state - avatar shows "looking around" animation when waiting for wake word
  const [isWakeWordListening, setIsWakeWordListening] = useState(false);
  // Skip intro phrase due to prewarmed session (intro already spoken during prewarm)
  const [skipIntroFromPrewarm] = useState(false);
  // Counter to trigger greeting animation on focus (incremented on focus gain)
  const [greetingTrigger, setGreetingTrigger] = useState(0);
  const lastUserMessageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Timer to auto-clear voice transcription (fade away user message after display)
  const voiceTranscriptionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Ref to track latest speaking duration (updated by effect, used in callbacks)
  const lastSpeakingDurationMsRef = useRef<number>(0);
  const llmChunkBufferRef = useRef<string>('');
  const llmChunkSessionRef = useRef<string | null>(null);

  // Track window focus to disable TTS in background windows (only frontmost plays audio)
  const [windowFocused, setWindowFocused] = useState(() =>
    typeof document !== 'undefined' ? document.hasFocus() : true
  );

  useEffect(() => {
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

  // Selected audio input device for voice recording
  const [selectedAudioDeviceId, setSelectedAudioDeviceId] = useState<string | undefined>(
    () => getStoredAudioDevice() ?? undefined
  );
  const handleAudioDeviceSelect = useCallback((deviceId: string) => {
    setSelectedAudioDeviceId(deviceId);
    storeAudioDevice(deviceId);
  }, []);
  // Selected audio output device for TTS playback
  const [selectedAudioOutputDeviceId, setSelectedAudioOutputDeviceId] = useState<
    string | undefined
  >(() => getStoredAudioOutputDevice() ?? undefined);
  const handleAudioOutputDeviceSelect = useCallback((deviceId: string) => {
    setSelectedAudioOutputDeviceId(deviceId);
    storeAudioOutputDevice(deviceId);
  }, []);

  // TTS audio playback for voice responses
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
    // In overlay window (windowed=true): always play audio
    // In main window: disable when not focused to prevent duplicate audio
    disabled: !windowed && !windowFocused,
    outputDeviceId: selectedAudioOutputDeviceId,
    // Update audioStartTime when TTS actually starts playing (for accurate lip sync)
    onPlaybackStart: () => {
      if (sessionIdForStreams) {
        updateAudioStartTime(sessionIdForStreams, Date.now());
      }
    },
  });

  // Legacy auto-speak refs - still used for cleanup during interrupts
  // The actual auto-speak processing is now handled by VoiceChatContainer's sentence-chunking
  const autoSpeakQueueRef = useRef<string[]>([]);
  const autoSpeakBufferRef = useRef<string>('');
  const lastStreamingOutputRef = useRef<string>('');
  const bargeInUntilRef = useRef<number>(0);
  const partialCommitTimerRef = useRef<number | null>(null);
  const lastPartialRef = useRef<string>('');
  const earlyCommitRef = useRef<{ text: string; timestamp: number } | null>(null);
  const lastTranscriptionRef = useRef<{ text: string; timestamp: number } | null>(null);
  const lastSentVoiceMessageRef = useRef<{ text: string; timestamp: number } | null>(null);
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
        console.log('[playTTSAudioFromUrl] Fetching audio buffer', { audioPath, resolved });
        const audioBuffer = await fetchArrayBufferWithSignedHeaders(resolved);
        console.log('[playTTSAudioFromUrl] Queueing TTS audio', {
          audioPath,
          resolved,
          size: audioBuffer.byteLength,
        });
        await queueTTSAudioAndWait(audioBuffer);
      } catch (err) {
        console.error('[playTTSAudioFromUrl] Error:', err);
      }
    },
    [queueTTSAudioAndWait]
  );

  const sendVoiceMessageOnce = useCallback(
    (text: string) => {
      const normalized = normalizeSpokenText(text);
      if (!normalized) return;
      const now = Date.now();
      const lastSent = lastSentVoiceMessageRef.current;
      if (lastSent && lastSent.text === normalized && now - lastSent.timestamp < 5000) {
        console.log('🎤 [ChatDialog:STT] Dropping duplicate voice message send', {
          textPreview: normalized.slice(0, 120),
          deltaMs: now - lastSent.timestamp,
          dedupeWindowMs: 5000,
        });
        return;
      }
      lastSentVoiceMessageRef.current = { text: normalized, timestamp: now };
      console.log('🎤 [ChatDialog:STT] Dispatching voice message send', {
        textPreview: normalized.slice(0, 120),
      });
      void sendVoiceMessage(text);
    },
    [sendVoiceMessage]
  );

  // Note: Filler phrases and voice language are now handled server-side in voice-websocket-service.ts

  const voiceServerLoopEnabled = ENABLE_VOICE_SERVER_LOOP;

  // Resolve wake words: prefer prop (from overlay init) over agent config
  const resolvedWakeWords = wakeWordsProp ?? agent?.wakeWords;

  const {
    recordingState,
    audioLevel: micAudioLevel,
    startRecording,
    stopRecording,
    setIdle,
    error: voiceError,
    speakerSegments,
    lastSpeakingDurationMs, // Duration of last speech segment for message display timing
    // WebSocket lifecycle (independent of mic)
    isWebSocketConnected,
    isWebSocketTTSPlaying, // TTS streaming via WebSocket (separate from file-based TTS)
    connectWebSocket,
    disconnectWebSocket,
    sendTextMessage: sendTextMessageViaWs, // Send text through voice websocket for TTS
  } = useVoiceService({
    sessionId: sessionIdForStreams ?? '',
    agentId, // Required prop - validation is done before starting voice mode
    agentName: agent?.name ?? agentId, // For intent classification context
    ttsVoiceOverride: agent?.providerSettings?.ttsVoice ?? null,
    ttsSpeedOverride: agent?.providerSettings?.ttsSpeed ?? null,
    deviceId: selectedAudioDeviceId, // User-selected microphone
    debug: false,
    // Disable audio in main window when overlay handles it
    disabled: !windowed && hasElectronOverlay,
    isTTSPlaying, // Pause audio capture while TTS is playing to avoid echo
    serverLoop: voiceServerLoopEnabled,
    wakeWords: resolvedWakeWords, // Prefer prop (from overlay init) over agent config
    summonedViaWakeWord,
    onTranscription: text => {
      const trimmed = text.trim();
      console.log('🎤 [ChatDialog:STT] Final transcription received', {
        sessionId: sessionIdForStreams ?? currentSession?.id ?? sessionId ?? null,
        textPreview: trimmed.slice(0, 120),
        length: trimmed.length,
        isVoiceMode: isVoiceModeRef.current,
        voiceServerLoopEnabled,
        pendingApprovalId: pendingToolApproval?.id ?? null,
      });
      // Ignore empty or very short transcriptions (likely noise/silence)
      if (!trimmed || trimmed.length < 2) {
        console.log('🎤 [ChatDialog:STT] Ignoring final transcription (too short)', {
          textPreview: trimmed.slice(0, 120),
          length: trimmed.length,
        });
        return;
      }
      const suppressSend =
        intentResolvedTranscriptionRef.current === trimmed ||
        intentResolvedTranscriptionRef.current === text;
      if (suppressSend) {
        console.log(
          '🎤 [ChatDialog:STT] Suppressing final transcription (intent already handled)',
          {
            textPreview: trimmed.slice(0, 120),
            intentResolvedPreview: (intentResolvedTranscriptionRef.current ?? '').slice(0, 120),
          }
        );
        intentResolvedTranscriptionRef.current = null;
      }
      const now = Date.now();
      const lastTranscription = lastTranscriptionRef.current;
      if (
        lastTranscription &&
        areLikelyDuplicateTranscriptions(lastTranscription.text, trimmed) &&
        now - lastTranscription.timestamp < 1500
      ) {
        console.log('🎤 [ChatDialog:STT] Ignoring near-duplicate final transcription', {
          previous: lastTranscription.text.slice(0, 120),
          next: trimmed.slice(0, 120),
          deltaMs: now - lastTranscription.timestamp,
        });
        return;
      }
      lastTranscriptionRef.current = { text: trimmed, timestamp: now };
      if (partialCommitTimerRef.current !== null) {
        window.clearTimeout(partialCommitTimerRef.current);
        partialCommitTimerRef.current = null;
      }
      bargeInUntilRef.current = 0;
      setVoiceTranscription(trimmed);
      // Start timer to fade out transcription - use speaking duration with min 3s, max 10s
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
      }
      // Add 1s buffer to speaking duration to account for processing delay
      const speakingDuration = lastSpeakingDurationMsRef.current;
      const displayTimeMs = Math.min(10000, Math.max(3000, speakingDuration + 1000));
      voiceTranscriptionTimerRef.current = setTimeout(() => {
        setVoiceTranscription(null);
      }, displayTimeMs);
      const normalizedFinal = normalizeSpokenText(trimmed);
      const earlyCommit = earlyCommitRef.current;
      if (earlyCommit) {
        const normalizedEarly = normalizeSpokenText(earlyCommit.text);
        if (
          Date.now() - earlyCommit.timestamp < 5000 &&
          (normalizedFinal.startsWith(normalizedEarly) ||
            normalizedEarly.startsWith(normalizedFinal))
        ) {
          console.log('🎤 [ChatDialog:STT] Ignoring final transcription (matched early commit)', {
            finalPreview: normalizedFinal.slice(0, 120),
            earlyPreview: normalizedEarly.slice(0, 120),
            deltaMs: Date.now() - earlyCommit.timestamp,
          });
          earlyCommitRef.current = null;
          return;
        }
      }
      if (voiceServerLoopEnabled) {
        const activeSessionId = sessionIdForStreams ?? null;
        if (activeSessionId) {
          markSessionActive(activeSessionId, {
            agentId,
            agentName: agent?.name ?? agentId,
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
      // Send transcription to chat API (same as typing and pressing Enter)
      if (!voiceServerLoopEnabled && !suppressSend) {
        // In voice mode, send the message. In text mode with mic, append to input.
        if (isVoiceModeRef.current) {
          console.log('🎤 [ChatDialog:STT] Sending final transcription as voice message', {
            sessionId: sessionIdForStreams ?? currentSession?.id ?? sessionId ?? null,
            textPreview: trimmed.slice(0, 120),
          });
          sendVoiceMessageOnce(trimmed);
        } else {
          // Text mode dictation - append transcription to input field
          console.log('🎤 [ChatDialog:STT] Appending final transcription to text input', {
            textPreview: trimmed.slice(0, 120),
          });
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
      console.log('🎤 [ChatDialog:STT] Partial transcription received', {
        sessionId: sessionIdForStreams ?? currentSession?.id ?? sessionId ?? null,
        textPreview: trimmed.slice(0, 120),
        isVoiceMode: isVoiceModeRef.current,
        voiceServerLoopEnabled,
      });
      setVoiceTranscription(trimmed);
      // Clear fade timer while user is still speaking (partials coming in)
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
        voiceTranscriptionTimerRef.current = null;
      }
      lastPartialRef.current = trimmed;
      if (partialCommitTimerRef.current !== null) {
        window.clearTimeout(partialCommitTimerRef.current);
        partialCommitTimerRef.current = null;
      }
      if (!shouldEndpointPartial(trimmed)) {
        return;
      }
      partialCommitTimerRef.current = window.setTimeout(() => {
        partialCommitTimerRef.current = null;
        if (lastPartialRef.current !== trimmed) {
          console.log('🎤 [ChatDialog:STT] Skipping partial early-commit (partial changed)', {
            currentPartialPreview: (lastPartialRef.current ?? '').slice(0, 120),
            commitCandidatePreview: trimmed.slice(0, 120),
          });
          return;
        }
        if (Date.now() < bargeInUntilRef.current) {
          console.log(
            '🎤 [ChatDialog:STT] Skipping partial early-commit (barge-in cooldown active)',
            {
              commitCandidatePreview: trimmed.slice(0, 120),
              remainingMs: bargeInUntilRef.current - Date.now(),
            }
          );
          return;
        }
        earlyCommitRef.current = { text: trimmed, timestamp: Date.now() };
        // Only early-commit in voice mode (not text mode dictation)
        if (!voiceServerLoopEnabled && isVoiceModeRef.current) {
          console.log('🎤 [ChatDialog:STT] Sending early-commit transcription as voice message', {
            sessionId: sessionIdForStreams ?? currentSession?.id ?? sessionId ?? null,
            textPreview: trimmed.slice(0, 120),
          });
          sendVoiceMessageOnce(trimmed);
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
            agentName: agent?.name ?? agentId,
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
            agentName: agent?.name ?? agentId,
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
      }
      // Handle interrupt - stop TTS only, don't abort session
      // Session abort is controlled by intent validation on the backend
      // (voice-interrupt-handler.ts validates if user actually wants to stop)
      if (event.type === 'interrupt') {
        bargeInUntilRef.current = Date.now() + 2000;
        autoSpeakQueueRef.current = [];
        autoSpeakBufferRef.current = '';
        if (partialCommitTimerRef.current !== null) {
          window.clearTimeout(partialCommitTimerRef.current);
          partialCommitTimerRef.current = null;
        }
        earlyCommitRef.current = null;
        stopTTSPlayback();
        // DON'T call abortStreaming() - session continues running
        // Backend will validate if the transcription is a real stop command
        // via intent manager before triggering session_stop
      }

      if (event.type === 'transcription' && event.text && activeVoiceSessionId) {
        if ((event as { fromWakeWord?: boolean }).fromWakeWord === true) {
          clearAwaitingUserMessage(activeVoiceSessionId);
          markSessionActive(activeVoiceSessionId, {
            agentId,
            agentName: agent?.name ?? agentId,
            lastActivity: Date.now(),
            isStreaming: true,
            prewarm: false,
          });
        }
        if ((event as { intentResolved?: boolean }).intentResolved === true) {
          intentResolvedTranscriptionRef.current = event.text;
        }
      }

      // Handle validated stop command from LLM intent classification
      if (event.type === 'session_stop_command') {
        void abortStreaming();
      }

      // Handle voice approval result from server
      if (event.type === 'voice_approval_result') {
        const eventSessionId =
          typeof (event as { sessionId?: unknown }).sessionId === 'string' &&
          (event as { sessionId?: string }).sessionId!.trim().length > 0
            ? (event as { sessionId?: string }).sessionId!.trim()
            : null;
        const approvalSessionId =
          eventSessionId ?? activeVoiceSessionId ?? sessionIdForStreams ?? null;
        console.log('🎤 [ChatDialog:STT] Received voice_approval_result', {
          sessionId: approvalSessionId,
          action: event.action ?? 'unknown',
          success: event.success,
          toolExecutionId:
            typeof (event as { toolExecutionId?: unknown }).toolExecutionId === 'string'
              ? (event as { toolExecutionId?: string }).toolExecutionId
              : null,
          originalTranscription: event.originalTranscription?.slice(0, 120) ?? null,
          errorMessage: event.errorMessage ?? null,
        });
        // Show the spoken response in the dialog
        if (event.spokenResponse) {
          queueVoiceDialogUpdate(approvalSessionId, event.spokenResponse, 'spoken', Date.now());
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
        // Clear pending approval UI immediately so chips disappear in voice mode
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
            agentName: agent?.name ?? agentId,
            lastActivity: Date.now(),
            isStreaming: false,
            hasPendingApproval: false,
          });
        }
        // Refresh pending approvals since they may have changed
        // The approval service will emit events that update the UI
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
                .getConversation(approvalSessionId)?.sessionContext;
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
              agentName: agent?.name ?? agentId,
              lastActivity: Date.now(),
              isStreaming: false,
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
              agentName: agent?.name ?? agentId,
              lastActivity: Date.now(),
              isStreaming: false,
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
          console.log('[ChatDialog] Voice session_created received:', {
            sessionId: trimmed,
            isNewSession,
            normalizedCurrentId,
          });
          if (isNewSession) {
            syncSessionId(trimmed);
            useSessionConversationStore.getState().clearConversation(trimmed);
          }
          const isPrewarmed = (event as { prewarmed?: boolean }).prewarmed === true;
          // Mark session active immediately so UI shows Stop button during voice summons
          const eventAgentId = (event as { agentId?: string }).agentId ?? agentId;
          markSessionActive(trimmed, {
            agentId: eventAgentId,
            agentName: agent?.name ?? eventAgentId,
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
              agentName: agent?.name ?? agentId,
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
        }
      }

      // Handle filtered transcriptions (noise, background speech, etc.)
      // Just ignore silently - could add UI feedback later if needed

      // Handle wake word listening state changes
      if (event.type === 'wake_word_listening') {
        setIsWakeWordListening(event.active === true);
      }

      // Handle wake word detected - stop wake word listening, start processing
      if (event.type === 'wake_word_detected') {
        setIsWakeWordListening(false);
        // Barge-in: stop any local TTS playback immediately when wake word is spoken
        stopTTSPlayback();
      }

      // Handle reasoning text - accumulate streaming text for the dialog display
      if (event.type === 'reasoning_text') {
        if (activeVoiceSessionId && event.text) {
          clearAwaitingUserMessage(activeVoiceSessionId);
          const store = useSessionConversationStore.getState();
          const conversation = store.getConversation(activeVoiceSessionId);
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
    // Client-side barge-in: stop TTS immediately when user speaks during playback
    onBargeIn: () => {
      console.log('[ChatDialog] Barge-in: stopping TTS playback');
      stopTTSPlayback();
    },
  });

  // Keep ref updated with latest speaking duration (for use in callbacks)
  lastSpeakingDurationMsRef.current = lastSpeakingDurationMs;

  const { sendUserText } = useConversationPipeline({
    serverLoopEnabled: voiceServerLoopEnabled,
    ensureSessionForVoice,
    sendTextMessageViaWs,
  });

  // Combined TTS state: true if either file-based TTS or WebSocket TTS is playing
  // This is critical for avatar animations, thinking state, and filler phrase timing
  const effectiveTTSPlaying = isTTSPlaying || isWebSocketTTSPlaying;
  // Only the active playback window should update the shared store.
  // When an avatar overlay is active, the main window must not override its TTS state.
  const shouldSyncTTSState = windowed || !avatarOverlayActive;
  const isApprovalListening = effectivePendingApproval?.status === 'pending';
  // ============================================================================
  // SYNC STATE TO voiceSessionStore
  // This enables VoiceChatContainer to read state directly from the store instead
  // of receiving props, eliminating prop drilling. Uses a stable voice store key.
  // ============================================================================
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
    clearStreamClick,
    clearSuggestion,
    clearWakeWordMessage,
    setLastSummonKey,
    setSessionMetadata,
    setApprovalLoading,
    clearVoiceCommand,
    setShowReasoningDialog,
    setDictating,
    clearDictationCommand,
  } = useVoiceSessionStore.getState();

  // Sync recording state (map from useVoiceService states to store states)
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

  // Sync mic audio level
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setMicAudioLevel(voiceStoreSessionId, micAudioLevel);
  }, [voiceStoreSessionId, micAudioLevel, setMicAudioLevel]);

  // Sync TTS playback state
  useEffect(() => {
    if (!voiceStoreSessionId || !shouldSyncTTSState) return;
    setTTSPlaying(voiceStoreSessionId, effectiveTTSPlaying);
  }, [voiceStoreSessionId, effectiveTTSPlaying, setTTSPlaying, shouldSyncTTSState]);

  // Sync TTS audio level
  useEffect(() => {
    if (!voiceStoreSessionId || !shouldSyncTTSState) return;
    setTTSAudioLevel(voiceStoreSessionId, ttsAudioLevel);
  }, [voiceStoreSessionId, ttsAudioLevel, setTTSAudioLevel, shouldSyncTTSState]);

  // Sync transcription
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    storeSetVoiceTranscription(voiceStoreSessionId, voiceTranscription);
  }, [voiceStoreSessionId, voiceTranscription, storeSetVoiceTranscription]);

  // Sync last user message
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    storeSetLastUserMessage(voiceStoreSessionId, lastUserMessage);
  }, [voiceStoreSessionId, lastUserMessage, storeSetLastUserMessage]);

  // Sync speaker segments
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setSpeakerSegments(voiceStoreSessionId, speakerSegments);
  }, [voiceStoreSessionId, speakerSegments, setSpeakerSegments]);

  // Sync voice error
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setVoiceError(voiceStoreSessionId, voiceError);
  }, [voiceStoreSessionId, voiceError, setVoiceError]);

  // Sync wake word listening state
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setWakeWordListening(voiceStoreSessionId, isWakeWordListening);
  }, [voiceStoreSessionId, isWakeWordListening, setWakeWordListening]);

  // Sync loading state
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setVoiceLoading(voiceStoreSessionId, shouldVoiceShowLoading);
  }, [voiceStoreSessionId, shouldVoiceShowLoading, setVoiceLoading]);

  // Sync streaming output
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setVoiceStoreStreamingOutput(voiceStoreSessionId, streamingOutput || null);
  }, [voiceStoreSessionId, streamingOutput, setVoiceStoreStreamingOutput]);

  // NOTE: Session metadata sync (agentId, agentName) is done later in the file
  // after resolvedAgentName is declared (around line 2870)

  // Sync pending approval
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
  }, [effectivePendingApproval, sessionIdForStreams, setPendingApproval, voiceStoreSessionId]);

  // NOTE: Approval loading state sync is done later in the component,
  // after avatarApprovalLoadingState is declared (around line 3501)

  // Cleanup session store and audio on unmount (avoid re-clearing on every re-render)
  const cleanupSessionIdRef = useRef(sessionIdForStreams);
  const stopTTSPlaybackRef = useRef(stopTTSPlayback);
  const isVoiceModeRef = useRef(isVoiceMode);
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
      // Persist current mode on unmount so reopening restores the same mode
      const currentMode = isVoiceModeRef.current ? 'voice' : 'text';
      setPreferredUIMode(currentMode).catch(() => {
        // Ignore errors during cleanup
      });
      // Stop audio playback when component unmounts (e.g., overlay window closes)
      stopTTSPlaybackRef.current();
      const id = cleanupSessionIdRef.current;
      if (id) {
        clearVoiceSession(id);
      }
    };
  }, [clearVoiceSession, setPreferredUIMode]);

  // Register TTS player for VoiceChatContainer to use
  useEffect(() => {
    if (!sessionIdForStreams || !playTTSAudioFromUrl) return;
    registerTTSPlayer(sessionIdForStreams, playTTSAudioFromUrl);
    return () => {
      unregisterTTSPlayer(sessionIdForStreams);
    };
  }, [sessionIdForStreams, playTTSAudioFromUrl]);

  const sessionForTimeline = useMemo(() => {
    // Prefer the session with more messages/data to handle race conditions
    // where store updates arrive before local state updates. Include the
    // optimistic initial session so remote/mobile embeds can paint immediately.
    const currentMsgCount = currentSession?.messages?.length ?? 0;
    const storeMsgCount = conversationFromStore?.messages?.length ?? 0;
    const initialMsgCount = initialSession?.messages?.length ?? 0;
    const currentToolCount = currentSession?.toolExecutions?.length ?? 0;
    const storeToolCount = conversationFromStore?.toolExecutions?.length ?? 0;
    const initialToolCount = initialSession?.toolExecutions?.length ?? 0;

    let bestSession = currentSession ?? conversationFromStore ?? initialSession ?? null;
    let bestScore =
      bestSession === currentSession
        ? currentMsgCount + currentToolCount
        : bestSession === conversationFromStore
          ? storeMsgCount + storeToolCount
          : initialMsgCount + initialToolCount;

    if (conversationFromStore && storeMsgCount + storeToolCount > bestScore) {
      bestSession = conversationFromStore;
      bestScore = storeMsgCount + storeToolCount;
    }
    if (initialSession && initialMsgCount + initialToolCount > bestScore) {
      bestSession = initialSession;
    }

    return (
      bestSession ??
      createPlaceholderSession({
        agentId,
        agentName: agent?.name ?? agentId,
      })
    );
  }, [agent?.name, agentId, conversationFromStore, currentSession, initialSession]);
  const hasAssistantMessageInTimeline = useMemo(
    () => hasAnyAssistantMessage(sessionForTimeline.messages),
    [sessionForTimeline.messages]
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
    const sanitizedExamplePhrases = examplePhrases
      .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
      .filter((phrase): phrase is string => phrase.length > 0);
    setTextTimelineExamplePhrases(voiceStoreSessionId, sanitizedExamplePhrases);
  }, [voiceStoreSessionId, examplePhrases, setTextTimelineExamplePhrases]);
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setTextTimelinePendingApprovalOverride(voiceStoreSessionId, visiblePendingApproval ?? null);
  }, [
    voiceStoreSessionId,
    visiblePendingApproval,
    setTextTimelinePendingApprovalOverride,
  ]);
  useEffect(() => {
    if (!voiceStoreSessionId) return;
    setTextTimelineHistoryState(voiceStoreSessionId, {
      hasOlderHistory,
      loadingOlderHistory,
    });
  }, [
    voiceStoreSessionId,
    hasOlderHistory,
    loadingOlderHistory,
    setTextTimelineHistoryState,
  ]);

  // Keep all voiceSessionStore reads/writes on the same stable key so mic toggles
  // don't dead-end when session identifiers are still transitioning (e.g. hidden/prewarm).
  const voiceSessionId = voiceStoreSessionId;

  // Sync UI configuration to voiceSessionStore
  useEffect(() => {
    if (!voiceSessionId) return;
    setUIConfig(voiceSessionId, {
      voiceServerLoopEnabled,
      isCompact: useUniversalWindowedSizing,
    });
  }, [voiceSessionId, voiceServerLoopEnabled, useUniversalWindowedSizing, setUIConfig]);

  // Sync greeting trigger to voiceSessionStore
  useEffect(() => {
    if (!voiceSessionId || greetingTrigger === 0) return;
    triggerVoiceGreeting(voiceSessionId);
  }, [voiceSessionId, greetingTrigger, triggerVoiceGreeting]);

  // Sync voice mode flag to store for UI components (ChatInputPanel)
  useEffect(() => {
    if (!voiceSessionId) return;
    setVoiceStoreMode(voiceSessionId, isVoiceMode);
  }, [isVoiceMode, voiceSessionId, setVoiceStoreMode]);

  // ============================================================================
  // LISTEN FOR ACTION TRIGGERS FROM voiceSessionStore
  // VoiceChatContainer sets these triggers instead of using callback props.
  // ChatDialog listens and handles them, then clears the trigger.
  // ============================================================================
  const voiceSessionKey = voiceSessionId ?? '';
  const pendingStreamClick = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.pendingStreamClick ?? null
  );
  const pendingSuggestion = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.pendingSuggestion ?? null
  );
  const voiceReasoningDialogOpen = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.showReasoningDialog ?? false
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
  const textTimelineTodoDialogOpenRequestNonce = useVoiceSessionStore(
    state => state.sessions[voiceSessionKey]?.textTimelineTodoDialogOpenRequestNonce ?? 0
  );
  const lastHandledLoadOlderHistoryRequestRef = useRef(0);
  useEffect(() => {
    if (!voiceSessionId) {
      lastHandledLoadOlderHistoryRequestRef.current = 0;
      return;
    }
    if (
      textTimelineLoadOlderHistoryRequestNonce <=
      lastHandledLoadOlderHistoryRequestRef.current
    ) {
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
    lastHandledAssistantDialogOpenRequestRef.current =
      textTimelineAssistantDialogOpenRequestNonce;
    void reconnectSession();
  }, [voiceSessionId, textTimelineAssistantDialogOpenRequestNonce, reconnectSession]);
  const lastHandledTodoDialogOpenRequestRef = useRef(0);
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
        .getConversation(targetSessionId)?.sessionContext;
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
        kind,
        updatedAt: updatedAt ?? Date.now(),
      });
    },
    [setLastDialogContent, updateLocalSessionContext]
  );

  useEffect(() => {
    if (!sessionIdForStreams || !pendingVoiceDialogRef.current) {
      return;
    }
    const pending = pendingVoiceDialogRef.current;
    pendingVoiceDialogRef.current = null;
    queueVoiceDialogUpdate(sessionIdForStreams, pending.text, pending.kind, pending.updatedAt);
  }, [queueVoiceDialogUpdate, sessionIdForStreams]);

  // Direct selector for pending wake word message - ensures re-render when message changes
  const pendingWakeWordMessageDirect = useVoiceSessionStore(
    state => state.sessions[sessionIdForStreams ?? '']?.pendingWakeWordMessage ?? null
  );

  // Handle stream click trigger from VoiceChatContainer
  useEffect(() => {
    const streamId = pendingStreamClick;
    if (!sessionIdForStreams || !streamId) return;
    // Clear the trigger first to prevent re-triggering
    clearStreamClick(sessionIdForStreams);
    // Open the live stream
    handleOpenLiveStream(sessionIdForStreams ?? '', streamId);
  }, [sessionIdForStreams, pendingStreamClick, clearStreamClick, sessionId]);

  const prevSessionIdRef = useRef<string | null>(null);
  const activeSessionId = sessionId ?? agentId;
  const layoutAgentId = currentSession?.agentId ?? agentId;
  useEffect(() => {
    if (!onSessionIdChange) {
      return;
    }
    onSessionIdChange(currentSession?.id ?? sessionId ?? null);
  }, [currentSession?.id, onSessionIdChange, sessionId]);

  useEffect(() => {
    autoSpeakQueueRef.current = [];
    autoSpeakBufferRef.current = '';
    lastStreamingOutputRef.current = '';
    lastPartialRef.current = '';
    earlyCommitRef.current = null;
    lastTranscriptionRef.current = null;
    lastSentVoiceMessageRef.current = null;
    if (partialCommitTimerRef.current !== null) {
      window.clearTimeout(partialCommitTimerRef.current);
      partialCommitTimerRef.current = null;
    }
  }, [currentSession?.id, isVoiceMode]);

  // Persist voice mode when toggling avatar mode
  const isVoiceModeInitializedRef = useRef(false);
  const lastPersistedVoiceModeRef = useRef<{ sessionId: string; voiceMode: boolean } | null>(null);
  useEffect(() => {
    // Only persist if we have a valid session
    const targetSessionId =
      normalizeChatSessionId(currentSession?.id) ?? normalizeChatSessionId(sessionId) ?? null;
    if (!targetSessionId || !agentId) {
      return;
    }

    // Skip if this is the initial render AND we're in chat mode (default)
    // But DO persist if starting in voice mode
    if (!isVoiceModeInitializedRef.current) {
      isVoiceModeInitializedRef.current = true;
      if (!isVoiceMode) {
        // Starting in chat mode (default) - no need to persist
        return;
      }
      // Starting in voice mode - fall through to persist
    }

    // Skip if we already persisted this exact value for this session
    if (
      lastPersistedVoiceModeRef.current?.sessionId === targetSessionId &&
      lastPersistedVoiceModeRef.current?.voiceMode === isVoiceMode
    ) {
      return;
    }

    // Track this toggle to avoid UI flicker from session context reload
    voiceModeOverrideRef.current = { value: isVoiceMode, timestamp: Date.now() };
    lastPersistedVoiceModeRef.current = { sessionId: targetSessionId, voiceMode: isVoiceMode };

    // Fire-and-forget tool call to persist voice mode (uses correct backend routing)
    const setVoiceModeArgs: SetVoiceModeInput = {
      action: 'set_voice_mode',
      sessionId: targetSessionId,
      agentId,
      voiceMode: isVoiceMode,
    };
    void executeTool({
      toolName: 'p1_chat',
      args: setVoiceModeArgs,
      agentId: 'root-agent',
      x_aglit_ai_tool_reason: 'UI: Update voice mode',
    }).catch((error: unknown) => {
      console.warn('⚠️ [ChatDialog] Error persisting voice mode:', error);
    });
  }, [isVoiceMode, agentId, currentSession?.id, sessionId]);

  // Notify parent of mode changes (used by remote chat to persist default mode)
  useEffect(() => {
    onModeChange?.(isVoiceMode ? 'voice' : 'text');
  }, [isVoiceMode, onModeChange]);

  // Restore voice mode from session context when switching sessions
  const prevVoiceModeSessionRef = useRef<string | null>(null);
  useEffect(() => {
    const activeSessionId = currentSession?.id ?? null;
    const previousSessionId = prevVoiceModeSessionRef.current;
    const override = voiceModeOverrideRef.current;

    // Only run when session actually changes
    if (activeSessionId === previousSessionId) {
      return;
    }

    // Session can transiently be null during create/adopt/hydration flows.
    // Don't force-toggle UI mode during that window.
    if (!activeSessionId) {
      prevVoiceModeSessionRef.current = activeSessionId;
      return;
    }

    // Prefer recent override (e.g., just toggled) to avoid UI flicker
    if (override && Date.now() - override.timestamp < 10_000) {
      // Skip reset - recent override
    } else {
      voiceModeOverrideRef.current = null;
      // Restore voice mode from session context if available, otherwise use the mode prop
      const sessionVoiceMode = currentSession?.sessionContext?.voiceMode;
      if (mode === 'voice') {
        // Explicitly opened in voice mode - stay in voice mode
        setIsVoiceMode(true);
      } else if (sessionVoiceMode === true) {
        // Session was previously in voice mode - restore it
        setIsVoiceMode(true);
      } else if (sessionVoiceMode === false) {
        // Session was previously in text mode - restore it
        setIsVoiceMode(false);
      }
    }

    prevVoiceModeSessionRef.current = activeSessionId;
  }, [currentSession?.id, currentSession?.sessionContext?.voiceMode, mode]);

  // Voice WebSocket and recording management for avatar mode
  // Consolidated into a single effect to avoid race conditions
  // - In main window with Electron overlay: do nothing, overlay handles voice
  // - In overlay window: start recording (which connects WS + mic)
  // - In main window without overlay: just connect WS for text input
  // Initialize to false so first render with isVoiceMode=true is detected as "entering"
  // This ensures startRecording() is called when overlay opens with mode='voice'
  const prevIsAvatarModeRef = useRef(false);
  const isRemoteChat = chatAPI.isRemote();
  useEffect(() => {
    const wasAvatarMode = prevIsAvatarModeRef.current;
    prevIsAvatarModeRef.current = isVoiceMode;
    const isEnteringAvatarMode = !wasAvatarMode && isVoiceMode;
    const isLeavingAvatarMode = wasAvatarMode && !isVoiceMode;

    // Main window with Electron overlay: let overlay handle voice exclusively
    if (!windowed && hasElectronOverlay) {
      if (isWebSocketConnected) {
        disconnectWebSocket();
      }
      return;
    }

    if (isEnteringAvatarMode) {
      // Entering avatar mode
      // Note: When mode='voice' is passed, the auto-start effect (line ~3226) will handle
      // voice startup via startVoiceSession() which properly creates/reuses a session.
      // We only need to handle the overlay case here when entering voice mode dynamically
      // (e.g., user clicked mic button while in text mode).
      if (windowed && recordingState === 'idle' && mode !== 'voice') {
        // Overlay window entering voice mode dynamically (not opened with mode='voice')
        // In this case, a session should already exist from text mode usage.
        startRecording().catch(() => {
          setIsVoiceMode(false);
        });
        // Update mode in Electron state so WakeWordSummonListener knows overlay is in voice mode
        const overlayAPI = (
          window as {
            avatarOverlayAPI?: {
              updateMode?: (mode: 'voice' | 'text') => Promise<{ success: boolean }>;
            };
          }
        ).avatarOverlayAPI;
        overlayAPI?.updateMode?.('voice');
      } else if (windowed && mode === 'voice') {
        // Overlay opened with mode='voice' - auto-start effect will handle via startVoiceSession()
        // Just update the mode in Electron state
        const overlayAPI = (
          window as {
            avatarOverlayAPI?: {
              updateMode?: (mode: 'voice' | 'text') => Promise<{ success: boolean }>;
            };
          }
        ).avatarOverlayAPI;
        overlayAPI?.updateMode?.('voice');
      } else if (isRemoteChat && recordingState === 'idle') {
        // Remote chat voice startup is handled by startVoiceSession() in the auto-start effect
        // (line ~3226) which properly calls ensureSessionForVoice() to create/reuse a session
        // before starting recording. Don't call startRecording() directly here.
        // Just connect WebSocket for text input in case we need it.
        if (!isWebSocketConnected) {
          void connectWebSocket();
        }
      } else if (!isWebSocketConnected) {
        // Main window or recording already active: just connect WS
        void connectWebSocket();
      }
    } else if (isLeavingAvatarMode) {
      // Leaving avatar mode: disconnect and hydrate session to load voice messages
      if (isWebSocketConnected) {
        disconnectWebSocket();
      }
      // Update mode in Electron state so WakeWordSummonListener can resume capture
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
      // Hydrate session to load messages that were created during voice mode
      // Voice server loop messages are stored on backend but not synced to frontend in real-time
      void reconnectSession();
    }
    // Note: Removed the catch-all "disconnect if not in voice mode but connected" condition.
    // This was interfering with wake word detection - the WebSocket may be connected by
    // WakeWordSummonListener, not by this dialog's voice session. Disconnecting here
    // would stop the wake word listener's audio capture.
  }, [
    isVoiceMode,
    recordingState,
    startRecording,
    windowed,
    hasElectronOverlay,
    isWebSocketConnected,
    connectWebSocket,
    disconnectWebSocket,
    reconnectSession,
    isRemoteChat,
  ]);

  // Focus-based voice pause/resume for overlay windows
  // Only the focused overlay window should have active voice recording
  useEffect(() => {
    if (!windowed) return; // Only applies to overlay windows

    const api = (
      window as {
        avatarOverlayAPI?: { onFocusChange?: (cb: (focused: boolean) => void) => () => void };
      }
    ).avatarOverlayAPI;

    if (!api?.onFocusChange) return;

    const unsubscribe = api.onFocusChange((focused: boolean) => {
      if (!isVoiceMode) return; // Only manage voice when in avatar mode

      if (focused) {
        // Window gained focus - trigger greeting animation and resume voice
        setGreetingTrigger(prev => prev + 1);
        if (!isWebSocketConnected && recordingState === 'idle') {
          startRecording().catch(console.error);
        }
      } else {
        // Window lost focus - pause voice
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

  // Performance monitoring
  usePerformanceMonitor('ChatDialog');
  const inlineMode = isPublicLayout || Boolean(props.inlineModeOverride) || windowed;
  const [exampleCarouselVariant, setExampleCarouselVariant] = useState<'default' | 'compact'>(
    useUniversalWindowedSizing ? 'compact' : 'default'
  );

  // For reasoning items, merge currentSession with conversationFromStore for the most complete view
  const sessionForReasoningItems = useMemo(() => {
    const currentMsgCount = currentSession?.messages?.length ?? 0;
    const storeMsgCount = conversationFromStore?.messages?.length ?? 0;
    const initialMsgCount = initialSession?.messages?.length ?? 0;
    const currentToolCount = currentSession?.toolExecutions?.length ?? 0;
    const storeToolCount = conversationFromStore?.toolExecutions?.length ?? 0;
    const initialToolCount = initialSession?.toolExecutions?.length ?? 0;

    let bestSession = currentSession ?? conversationFromStore ?? initialSession ?? null;
    let bestScore =
      bestSession === currentSession
        ? currentMsgCount + currentToolCount
        : bestSession === conversationFromStore
          ? storeMsgCount + storeToolCount
          : initialMsgCount + initialToolCount;

    if (conversationFromStore && storeMsgCount + storeToolCount > bestScore) {
      bestSession = conversationFromStore;
      bestScore = storeMsgCount + storeToolCount;
    }
    if (initialSession && initialMsgCount + initialToolCount > bestScore) {
      bestSession = initialSession;
    }
    return bestSession;
  }, [currentSession, conversationFromStore, initialSession]);

  const timelineItems = useMemo(
    () =>
      buildTimelineItems(sessionForReasoningItems, {
        includeHiddenMessages: showHiddenMessages,
        hidePrewarmGreeting,
      }),
    [sessionForReasoningItems, showHiddenMessages, hidePrewarmGreeting]
  );

  const collapsedReasoningItems = useMemo(
    () =>
      collapseAssistantTimelineItems(timelineItems, sessionForReasoningItems?.toolExecutions ?? []),
    [timelineItems, sessionForReasoningItems?.toolExecutions]
  );

  const voiceReasoningTimelineItems = useMemo(
    () =>
      buildTimelineItems(sessionForReasoningItems, {
        includeHiddenMessages: true,
        hidePrewarmGreeting: false,
      }),
    [sessionForReasoningItems]
  );

  const collapsedVoiceReasoningItems = useMemo(
    () =>
      collapseAssistantTimelineItems(
        voiceReasoningTimelineItems,
        sessionForReasoningItems?.toolExecutions ?? []
      ),
    [voiceReasoningTimelineItems, sessionForReasoningItems?.toolExecutions]
  );

  const voiceReasoningToolMessages = useMemo(() => {
    const executions = sessionForReasoningItems?.toolExecutions ?? [];
    if (executions.length === 0) {
      return [] as AssistantChainMessage[];
    }

    const synthetic: AssistantChainMessage[] = [];
    executions.forEach(execution => {
      if (!execution) {
        return;
      }
      const args = execution.arguments ?? {};
      const executionTimestamp =
        toTimestamp(
          (execution as { timestamp?: string | number | Date }).timestamp ??
            (execution as { createdAt?: string | number | Date }).createdAt ??
            (execution as { updatedAt?: string | number | Date }).updatedAt
        ) ?? Date.now();
      const timestamp = new Date(executionTimestamp);

      let text: string | null = null;
      let kind: 'assistant' | 'spoken' | 'tool' | null = null;

      if (execution.toolName === 'p1_avatar' && args.action === 'speak') {
        const spoken = typeof args.text === 'string' ? args.text.trim() : '';
        if (spoken) {
          text = spoken;
          kind = 'spoken';
        }
      }

      if (!text && execution.toolName === 'p1_system' && args.action === 'respond_to_user') {
        const finalMessage = typeof args.finalMessage === 'string' ? args.finalMessage.trim() : '';
        if (finalMessage) {
          text = finalMessage;
          kind = 'assistant';
        }
      }

      if (!text) {
        const reason = resolveToolReason(execution as ToolExecutionRecord);
        if (reason) {
          text = reason;
          kind = 'tool';
        }
      }

      if (!text || !kind) {
        return;
      }

      const metadata = execution.metadata as Record<string, unknown> | undefined;
      synthetic.push({
        role: 'assistant',
        content: text,
        timestamp,
        messageType: kind === 'tool' ? 'thought' : undefined,
        metadata: {
          ...(metadata ?? {}),
          fromVoiceAssistant: kind !== 'tool',
          fromVoiceToolReason: kind === 'tool',
          fromVoiceReasoning: kind === 'tool',
          isReasoning: kind === 'tool',
        },
        tools: kind === 'tool' ? ([execution] as ToolExecutionRecord[]) : [],
      } as AssistantChainMessage);
    });

    return synthetic;
  }, [sessionForReasoningItems?.toolExecutions]);

  const explicitSessionPlaceholderWaiting = Boolean(
    sessionId &&
    initialSession?.sessionContext &&
    (initialSession.sessionContext as Record<string, unknown>).__aglitPlaceholderSnapshot ===
      true &&
    ((currentSession?.messages?.length ?? 0) === 0 ||
      (currentSession?.id ?? null) !== (sessionId ?? null)) &&
    (currentSession?.toolExecutions?.length ?? 0) === 0
  );

  const exampleChipsVisible = useMemo(() => {
    if (explicitSessionPlaceholderWaiting) {
      return false;
    }
    // Never show examples while a run is active.
    if (isChatActive) {
      return false;
    }
    // Show example chips when no timeline items OR when only prewarm assistant message exists
    // (no visible user messages yet - user hasn't interacted)
    if (timelineItems.length === 0) {
      return true;
    }
    // Check if only assistant messages exist (prewarm greeting) with no user messages
    const hasUserMessage = timelineItems.some(
      item => item.type === 'message' && (item.data as any)?.role === 'user'
    );
    if (hasUserMessage) {
      return false;
    }
    // Hide while session is being hydrated (prevents stale prewarm/example flicker on session switch)
    if (hydratingSession) {
      return false;
    }
    // If we're explicitly waiting for user input, keep examples visible.
    if (awaitingUserMessage) {
      return true;
    }
    // Hide when loading/thinking (applies to all modes including avatar)
    if (loading) {
      return false;
    }
    // Hide when streaming response
    if (streamingOutput && streamingOutput.length > 0) {
      return false;
    }
    return true;
  }, [
    awaitingUserMessage,
    explicitSessionPlaceholderWaiting,
    hydratingSession,
    isChatActive,
    loading,
    streamingOutput,
    timelineItems,
  ]);

  // Note: hasActiveToolExecution was used for filler phrase timing, now handled server-side

  // Note: Filler phrases are now handled server-side in voice-websocket-service.ts

  // NOTE: Auto-speak for streaming text is now handled by VoiceChatContainer's
  // sentence-chunking logic, which provides lower latency by speaking sentences
  // as they stream in. This effect only clears refs when not in avatar mode.
  useEffect(() => {
    if (!isVoiceMode) {
      lastStreamingOutputRef.current = '';
      autoSpeakBufferRef.current = '';
    }
  }, [isVoiceMode]);

  // Note: collapsedMessages, expandedTools, expandedArgs state moved to
  // useTextChatTimelineController hook inside TextChatTimeline

  const autoSpeakStartRef = useRef(false);

  // Live stream UI state (active streams, handlers)
  const {
    activeStreamId,
    pendingExpandedStreamRef,
    handleOpenLiveStream,
    handleCloseLiveStream,
    setActiveStreamId,
  } = useLiveStreamUI({
    initialActiveStreamId,
    sessionId: sessionIdForStreams ?? sessionForTimeline.id ?? null,
    agentId: layoutAgentId,
    isOpen,
    liveStreams,
  });
  const openLiveStreamWithTracking = useCallback(
    (targetSessionId: string, streamId: string, source: string) => {
      trackChatInteraction('chat_live_stream_opened', {
        source,
        stream_id: streamId,
      });
      handleOpenLiveStream(targetSessionId, streamId);
    },
    [handleOpenLiveStream, trackChatInteraction]
  );
  const closeLiveStreamWithTracking = useCallback(() => {
    if (activeStreamId) {
      trackChatInteraction('chat_live_stream_closed', {
        stream_id: activeStreamId,
      });
    }
    handleCloseLiveStream();
  }, [activeStreamId, handleCloseLiveStream, trackChatInteraction]);

  // Ref for tracking last persisted layout (used below for layout persistence effect)

  const [todoDialogSignal, setTodoDialogSignal] = useState(0);
  const [isAssistantReasoningOpen, setIsAssistantReasoningOpen] = useState(false);
  const [isMemoryDialogOpen, setIsMemoryDialogOpen] = useState(false);
  const overlayAgentMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const [overlayAgentMenuOpen, setOverlayAgentMenuOpen] = useState(false);
  const [overlayAgentSettingsDialog, setOverlayAgentSettingsDialog] =
    useState<HomeAgentSettingsDialogKey>(null);
  const [assistantReasoningMessages, setAssistantReasoningMessages] = useState<
    AssistantChainMessage[] | null
  >(null);
  const [assistantReasoningTargetKey, setAssistantReasoningTargetKey] = useState<string | null>(
    null
  );
  const assistantReasoningScrollRef = useRef<HTMLDivElement | null>(null);
  const [reasoningSelectedTool, setReasoningSelectedTool] = useState<ToolExecutionRecord | null>(
    null
  );
  const timelineContainerRef = useRef<HTMLDivElement | null>(null);
  const attachmentSessionId =
    sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? agentId ?? 'pending-session';
  const getPendingAttachment = useAttachmentStore(state => state.getPendingAttachment);
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);
  const readAttachmentAsBase64 = useAttachmentStore(state => state.readAttachmentAsBase64);

  // Note: Auto-collapse logic for long messages has been moved to useTextChatTimelineController.
  // The controller hook manages collapsedMessages state internally within TextChatTimeline.

  const computeExampleVariant = useCallback(() => {
    if (typeof window === 'undefined') {
      return;
    }

    if (useUniversalWindowedSizing) {
      setExampleCarouselVariant(prev => (prev === 'compact' ? prev : 'compact'));
      return;
    }

    const rect = timelineContainerRef.current?.getBoundingClientRect();
    const containerHeight = rect?.height ?? window.innerHeight;
    const viewportHeight = window.innerHeight;
    const minContainerHeight = 450;
    const minViewportHeight = 650;
    const compactByContainer = containerHeight <= minContainerHeight;
    const compactByViewport = viewportHeight <= minViewportHeight;
    const shouldCompact = compactByContainer || compactByViewport;

    setExampleCarouselVariant(prev => {
      const next = shouldCompact ? 'compact' : 'default';
      return prev === next ? prev : next;
    });
  }, [layout, useUniversalWindowedSizing]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleResize = () => {
      computeExampleVariant();
    };

    computeExampleVariant();
    window.addEventListener('resize', handleResize);

    const node = timelineContainerRef.current;
    const ResizeObserverCtor =
      typeof window !== 'undefined' && 'ResizeObserver' in window
        ? (window.ResizeObserver as typeof ResizeObserver)
        : null;
    let observer: ResizeObserver | null = null;

    if (node && ResizeObserverCtor) {
      observer = new ResizeObserverCtor(() => {
        computeExampleVariant();
      });
      observer.observe(node);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      if (observer) {
        observer.disconnect();
      }
    };
  }, [computeExampleVariant, timelineItems.length]);

  const formatTimestamp = useCallback((date: Date | string) => DEFAULT_FORMAT_TIMESTAMP(date), []);

  // Rotate through example phrases every 3 seconds
  const placeholderHints = useMemo(
    () => CHAT_INPUT_PLACEHOLDER_HINTS.map(item => item.trim()).filter(item => item.length > 0),
    []
  );
  const currentExamplePhrase = useIntervalRotation(placeholderHints, 8000);

  const placeholder = useMemo(() => {
    if (messagePlaceholder) {
      return messagePlaceholder;
    }
    if (currentExamplePhrase) {
      return `${currentExamplePhrase.trim()}`;
    }
    return 'Ask a follow-up question…';
  }, [currentExamplePhrase, messagePlaceholder]);

  const providerLabel = useMemo(() => {
    const raw = currentSession?.sessionContext?.providerSettings?.chatProvider ?? null;
    if (!raw) return null;
    const normalized = typeof raw === 'string' ? normalizeProviderInput(raw) : raw;
    return providerDisplayLabel(normalized);
  }, [currentSession?.sessionContext?.providerSettings?.chatProvider]);

  const sessionConfigSummary = useSessionConfigSummary({
    currentSession,
    agent,
    agentId,
    sessionId,
    systemChatProvider,
    systemVisionProvider,
  });

  useEffect(() => {
    if (!settingsSessionId) return;
    updateSettingsSession(settingsSessionId, {
      sessionConfigSummary,
      toolSummary,
      sessionProfiles,
      autoApproveTools,
      allowAgentViewUserActions: shareUserActionsWithAgent,
      showHiddenMessages,
      chatTitle: sessionTitle,
      renameSaving: renameInProgress,
    });
  }, [
    settingsSessionId,
    sessionConfigSummary,
    toolSummary,
    sessionProfiles,
    autoApproveTools,
    shareUserActionsWithAgent,
    showHiddenMessages,
    sessionTitle,
    renameInProgress,
    updateSettingsSession,
  ]);

  useEffect(() => {
    return () => {
      if (settingsSessionId) {
        clearSettingsSession(settingsSessionId);
      }
    };
  }, [clearSettingsSession, settingsSessionId]);

  const toolNames = useMemo(
    () => collectToolNames(currentSession?.toolExecutions),
    [currentSession?.toolExecutions]
  );

  const resolvedAgentName = useMemo(
    () => agent?.name ?? currentSession?.agentName ?? agentId,
    [agent?.name, currentSession?.agentName, agentId]
  );
  const readActionsAutoApproved = toolApprovalMode === 'read_only';
  const overlayAgentForSettingsDialogs = useMemo(
    () =>
      ({
        id: agentId,
        name: resolvedAgentName,
        description: agent?.description,
        shortDescription: agent?.shortDescription,
        picture: agent?.picture ?? undefined,
        toolIds: agent?.toolIds,
        securityConfig: agent?.securityConfig as Agent['securityConfig'],
        systemPrompt: '',
      }) as Agent,
    [
      agent?.description,
      agent?.picture,
      agent?.securityConfig,
      agent?.shortDescription,
      agent?.toolIds,
      agentId,
      resolvedAgentName,
    ]
  );
  const handleToggleReadActionApprovals = useCallback(() => {
    void setToolApprovalMode(readActionsAutoApproved ? 'all' : 'read_only');
  }, [readActionsAutoApproved, setToolApprovalMode]);

  // Sync session metadata (agentId, agentName) to voiceSessionStore
  // This enables VoiceChatContainer to read agent info from the store instead of props
  useEffect(() => {
    if (!sessionIdForStreams) return;
    setSessionMetadata(sessionIdForStreams, agentId, resolvedAgentName ?? null);
  }, [sessionIdForStreams, agentId, resolvedAgentName, setSessionMetadata]);

  // Send agent info to overlay when active
  useEffect(() => {
    if (!avatarOverlayActive) return;

    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            sendAgentInfo?: (
              agentId: string,
              info: {
                name: string;
                introductionPhrases?: string[];
                examplePhrases?: string[];
                fillerPhrases?: string[];
                agentConfig?: ApiAgent | Agent | null;
              }
            ) => Promise<{ success: boolean }>;
          };
        };
      }
    ).electronAPI;

    const sendAgentInfo = electronAPI?.avatarMode?.sendAgentInfo;
    if (sendAgentInfo) {
      // Wait for agent data to be loaded before sending
      // The effect will re-run when agent.name changes
      if (!agent?.name) {
        console.log('[ChatDialog] Waiting for agent data to load before sending agent info');
        return;
      }

      // Delay to ensure overlay React has mounted and registered listeners
      const timeoutId = setTimeout(() => {
        const effectiveIntroPhrases = suggestedPhrases?.introductionPhrase
          ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
          : (agent?.introductionPhrases ?? []);
        const overlayAgentConfig = agentConfig
          ? {
              ...agentConfig,
              name: resolvedAgentName,
              introductionPhrases: effectiveIntroPhrases,
              fillerPhrases: agent?.fillerPhrases ?? agentConfig.fillerPhrases,
              wakeWords: resolvedWakeWords ?? agentConfig.wakeWords,
            }
          : null;
        console.log('[ChatDialog] Sending agent info to overlay:', {
          agentId,
          name: resolvedAgentName,
          introductionPhrases: effectiveIntroPhrases.length,
        });
        sendAgentInfo(agentId, {
          name: resolvedAgentName,
          introductionPhrases: effectiveIntroPhrases,
          examplePhrases: examplePhrases ?? [],
          fillerPhrases: agent?.fillerPhrases ?? [],
          agentConfig: overlayAgentConfig ?? undefined,
        }).catch(err => {
          console.warn('[ChatDialog] Failed to send agent info:', err);
        });
      }, 500); // Increased delay to 500ms
      return () => clearTimeout(timeoutId);
    }
  }, [
    avatarOverlayActive,
    agentId,
    resolvedAgentName,
    agent?.name,
    agent?.introductionPhrases,
    agent?.fillerPhrases,
    suggestedPhrases?.introductionPhrase,
    examplePhrases,
    resolvedWakeWords,
  ]);

  const agentVersion = useMemo(() => {
    if (agent?.version != null) return agent.version;
    if (typeof currentSession?.sessionContext?.agentVersion === 'number') {
      return currentSession.sessionContext.agentVersion;
    }
    return null;
  }, [agent?.version, currentSession?.sessionContext?.agentVersion]);

  const metadataTooltip = useMemo(() => {
    const segments: string[] = [];
    if (providerLabel) {
      segments.push(`Provider: ${providerLabel}`);
    }
    const chatModel = currentSession?.sessionContext?.providerSettings?.chatModel;
    if (chatModel) {
      segments.push(`Model: ${chatModel}`);
    }
    if (typeof agentVersion === 'number') {
      segments.push(`Version: v${agentVersion}`);
    }
    if (toolNames.length > 0) {
      segments.push(`Tools:\n${toolNames.map(name => `• ${name}`).join('\n')}`);
    }
    return segments.length > 0 ? segments.join('\n\n') : null;
  }, [
    agentVersion,
    currentSession?.sessionContext?.providerSettings?.chatModel,
    providerLabel,
    toolNames,
  ]);

  const latestFollowUp = useMemo(() => {
    let latest: { suggestions: string[]; timestamp: number } | null = null;

    for (const item of timelineItems) {
      if (item.type !== 'message') {
        continue;
      }
      if (!item.data || item.data.role !== 'assistant') {
        continue;
      }
      const metadata = (item.data as { metadata?: Record<string, unknown> }).metadata;
      const messageMetadataSuggestions = sanitizeSuggestionList(metadata?.followUpSuggestions);
      if (messageMetadataSuggestions.length > 0) {
        const messageTimestamp = toTimestamp(item.timestamp) ?? 0;
        if (!latest || messageTimestamp > latest.timestamp) {
          latest = {
            suggestions: messageMetadataSuggestions,
            timestamp: messageTimestamp,
          };
        }
      }
      const tools = Array.isArray(item.data.tools)
        ? (item.data.tools as ToolExecutionRecord[])
        : [];
      for (const tool of tools) {
        if (!tool) {
          continue;
        }
        const collected = collectFollowUpSuggestions(tool);
        if (!collected) {
          continue;
        }
        const baseTimestamp =
          collected.timestamp ?? toTimestamp(tool.timestamp) ?? toTimestamp(item.timestamp) ?? 0;
        if (!latest || baseTimestamp > latest.timestamp) {
          latest = {
            suggestions: collected.suggestions,
            timestamp: baseTimestamp,
          };
        }
      }
    }

    if (!latest) {
      const fallbackSuggestions = sanitizeSuggestionList(sessionForTimeline?.followUpSuggestions);
      if (fallbackSuggestions.length === 0) {
        return null;
      }
      return {
        suggestions: fallbackSuggestions,
        timestamp: toTimestamp(sessionForTimeline?.startTime) ?? 0,
      };
    }

    const latestTimestamp = latest.timestamp;
    const userMessages = sessionForTimeline?.messages ?? [];
    const userResponded = userMessages.some(message => {
      if (message.role !== 'user') {
        return false;
      }
      const messageTimestamp = toTimestamp(message.timestamp);
      return messageTimestamp !== null && messageTimestamp > latestTimestamp;
    });

    if (userResponded) {
      return null;
    }

    return latest;
  }, [sessionForTimeline, timelineItems]);

  const followUpSuggestions = latestFollowUp?.suggestions ?? [];
  const fallbackFollowUpSuggestions = useMemo(() => {
    const prewarmSuggestions = sanitizeSuggestionList(
      sessionForTimeline?.sessionContext?.prewarmExamplePhrases
    );
    if (prewarmSuggestions.length > 0) {
      return prewarmSuggestions;
    }
    const learnedSuggestions = sanitizeSuggestionList(suggestedPhrases?.examplePhrases);
    if (learnedSuggestions.length > 0) {
      return learnedSuggestions;
    }
    return sanitizeSuggestionList(examplePhrases);
  }, [
    examplePhrases,
    sessionForTimeline?.sessionContext?.prewarmExamplePhrases,
    suggestedPhrases?.examplePhrases,
  ]);
  const visibleFollowUpSuggestions =
    followUpSuggestions.length > 0
      ? followUpSuggestions
      : awaitingUserMessage
        ? fallbackFollowUpSuggestions
        : [];
  const handleFollowUpSuggestionClick = useCallback(
    (suggestion: string) => {
      const normalizedSuggestion = suggestion.trim();
      if (normalizedSuggestion.length > 0) {
        trackChatInteraction('chat_follow_up_suggestion_selected', {
          suggestion_length: normalizedSuggestion.length,
        });
      }
      // Show user message in avatar mode (like voice transcription)
      if (isVoiceMode && normalizedSuggestion) {
        if (lastUserMessageTimerRef.current) {
          clearTimeout(lastUserMessageTimerRef.current);
        }
        setLastUserMessage(normalizedSuggestion);
        // Clear after 5 seconds
        lastUserMessageTimerRef.current = setTimeout(() => {
          setLastUserMessage(null);
        }, 5000);
      }
      // Use handleExamplePhraseClick which auto-submits the message
      handleExamplePhraseClick(suggestion);
    },
    [handleExamplePhraseClick, isVoiceMode, trackChatInteraction]
  );

  // Handle suggestion trigger from VoiceChatContainer
  useEffect(() => {
    const suggestion = pendingSuggestion;
    if (!sessionIdForStreams || !suggestion) return;
    // Clear the trigger first to prevent re-triggering
    clearSuggestion(sessionIdForStreams);
    // Send the suggestion as a message
    handleFollowUpSuggestionClick(suggestion);
  }, [sessionIdForStreams, pendingSuggestion, clearSuggestion, handleFollowUpSuggestionClick]);

  // Handle wake word summon message trigger from WakeWordSummonListener
  // Note: wakeWordMessageDispatched is used by VoiceChatContainer to skip intro phrase,
  // but we always dispatch the message here (don't skip based on that flag)
  // IMPORTANT: Skip dispatch when overlay is active - the overlay handles its own dispatch
  useEffect(() => {
    // Skip if avatar overlay is active IN THE MAIN WINDOW - the overlay window handles message dispatch
    // This prevents duplicate audio/messages from both main window and overlay
    // But if we ARE the overlay window (windowed=true), we should dispatch
    if (avatarOverlayActive && !windowed) return;

    // Use direct selector for more reliable reactivity
    const pendingMessage = pendingWakeWordMessageDirect;
    if (!sessionIdForStreams || !pendingMessage) return;

    // In windowed mode, prefer the summonMessage prop and avoid double-dispatch.
    // If summonMessage is present, clear the pending store message and exit.
    if (windowed && summonMessage) {
      clearWakeWordMessage(sessionIdForStreams);
      return;
    }

    console.log(`[ChatDialog] Store-based wake word dispatch firing: "${pendingMessage}"`);
    const trimmed = pendingMessage.trim();
    if (!trimmed) {
      clearWakeWordMessage(sessionIdForStreams);
      return;
    }

    clearWakeWordMessage(sessionIdForStreams);

    if (isVoiceMode) {
      if (lastUserMessageTimerRef.current) {
        clearTimeout(lastUserMessageTimerRef.current);
      }
      setLastUserMessage(trimmed);
      // Use speaking duration with min 3s, max 10s
      const speakingDuration = lastSpeakingDurationMsRef.current;
      const displayTimeMs = Math.min(10000, Math.max(3000, speakingDuration + 1000));
      lastUserMessageTimerRef.current = setTimeout(() => {
        setLastUserMessage(null);
      }, displayTimeMs);
    }

    if (!isVoiceMode || !voiceServerLoopEnabled) {
      console.warn('[ChatDialog] Wake word summon skipped (voice server loop disabled)', {
        sessionId: sessionIdForStreams,
        isVoiceMode,
        voiceServerLoopEnabled,
      });
      return;
    }

    // Server loop already invoked the backend; avoid double-dispatching.
    // The transcription event updates local UI state.
    console.log('[ChatDialog] Wake word message handled by server loop; skipping sendUserText');
  }, [
    avatarOverlayActive,
    windowed,
    sessionIdForStreams,
    pendingWakeWordMessageDirect,
    summonMessage,
    clearWakeWordMessage,
    isVoiceMode,
    voiceServerLoopEnabled,
  ]);

  // Handle summonMessage prop directly (bypasses store for reliability in windowed mode)
  // Track which session+message combo was dispatched to handle HMR and window reuse
  const dispatchedSummonKeyRef = useRef<string | null>(null);
  // Use refs to avoid effect re-runs when function references change
  const sendVoiceMessageRef = useRef(sendVoiceMessage);
  const sendTextMessageRef = useRef(sendTextMessage);
  const sendTextMessageViaWsRef = useRef(sendTextMessageViaWs);
  sendVoiceMessageRef.current = sendVoiceMessage;
  sendTextMessageRef.current = sendTextMessage;
  sendTextMessageViaWsRef.current = sendTextMessageViaWs;

  useEffect(() => {
    // Only dispatch in windowed mode with a summonMessage
    if (!windowed || !summonMessage) return;
    const trimmed = summonMessage.trim();
    if (!trimmed) return;

    // Note: wakeWordMessageDispatched is used by VoiceChatContainer to skip intro phrase,
    // NOT to skip the message dispatch. We still need to send the summonMessage here.

    const dispatchSummon = async () => {
      const ensuredSessionId = sessionIdForStreams ?? (await ensureSessionForVoice());
      if (!ensuredSessionId) {
        console.warn('[ChatDialog] sendSummonMessage: no session available');
        return;
      }

      // Create a unique key for this session + message combo
      const summonKey = `${ensuredSessionId}:${trimmed}`;
      const summonState = useVoiceSessionStore.getState().sessions[ensuredSessionId];
      if (
        summonState?.lastSummonKey === summonKey &&
        summonState.lastSummonAt &&
        Date.now() - summonState.lastSummonAt < 30_000
      ) {
        return;
      }

      // Skip if this exact session+message was already dispatched
      if (dispatchedSummonKeyRef.current === summonKey) {
        return;
      }

      // Mark this session+message as dispatched
      dispatchedSummonKeyRef.current = summonKey;
      setLastSummonKey(ensuredSessionId, summonKey, Date.now());

      console.log(
        `[ChatDialog] Dispatching summon: "${trimmed}", agent=${agentId}, session=${ensuredSessionId}, voiceMode=${isVoiceMode}, serverLoop=${voiceServerLoopEnabled}, wsConnected=${isWebSocketConnected}`
      );

      let summonAttachments: AttachmentPayload[] | undefined;
      const pendingSummonAttachment =
        getPendingAttachment(ensuredSessionId) ??
        getPendingAttachment(sessionIdForStreams ?? '') ??
        getPendingAttachment(attachmentSessionId);
      if (pendingSummonAttachment) {
        try {
          const base64 = await readAttachmentAsBase64(pendingSummonAttachment.file);
          summonAttachments = [
            {
              ...pendingSummonAttachment,
              name:
                pendingSummonAttachment.name || pendingSummonAttachment.file.name || 'attachment',
              mimeType:
                pendingSummonAttachment.mimeType ||
                pendingSummonAttachment.file.type ||
                'application/octet-stream',
              size: pendingSummonAttachment.size ?? pendingSummonAttachment.file.size,
              base64,
              localUri: pendingSummonAttachment.previewUrl ?? undefined,
            },
          ];
        } catch (error) {
          console.error('[ChatDialog] Failed to prepare summon attachment:', error);
          showError(t('chat.dialogErrors.failedPrepareAttachment'));
          return;
        }
      }

      if (isVoiceMode) {
        if (lastUserMessageTimerRef.current) {
          clearTimeout(lastUserMessageTimerRef.current);
        }
        setLastUserMessage(trimmed);
        // Use speaking duration with min 3s, max 10s
        const speakingDuration = lastSpeakingDurationMsRef.current;
        const displayTimeMs = Math.min(10000, Math.max(3000, speakingDuration + 1000));
        lastUserMessageTimerRef.current = setTimeout(() => {
          setLastUserMessage(null);
        }, displayTimeMs);
      }

      if (isVoiceMode && voiceServerLoopEnabled && !summonAttachments?.length) {
        // Wait for WebSocket to connect (up to 2 seconds) before falling back to HTTP
        // This ensures filler phrases are spoken via startServerSideInvocation
        const waitForWsConnection = async (): Promise<boolean> => {
          const maxWaitMs = 2000;
          const pollIntervalMs = 100;
          const startTime = Date.now();
          while (Date.now() - startTime < maxWaitMs) {
            if (useVoiceServiceStore.getState().connectionState === 'connected') {
              return true;
            }
            await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
          }
          return false;
        };

        const wsConnected = isWebSocketConnected || (await waitForWsConnection());
        if (wsConnected) {
          // Voice server loop: use WebSocket path which triggers startServerSideInvocation
          // This plays filler phrases and handles TTS streaming properly
          console.log('[ChatDialog] Summon: WebSocket connected, using WS path for filler phrases');
          void sendUserText(trimmed, { source: 'summon-prop' });
          return;
        }
        console.warn('[ChatDialog] Summon fallback: WebSocket not connected after 2s, using HTTP');
      }
      {
        // HTTP path (text mode or voice server loop disabled)
        const sendFn = isVoiceMode ? sendVoiceMessageRef.current : sendTextMessageRef.current;
        Promise.resolve(
          sendFn(
            trimmed,
            summonAttachments?.length ? { attachments: summonAttachments } : undefined
          )
        )
          .then(() => {
            if (summonAttachments?.length) {
              clearPendingAttachment(ensuredSessionId);
              if (sessionIdForStreams && sessionIdForStreams !== ensuredSessionId) {
                clearPendingAttachment(sessionIdForStreams);
              }
              if (attachmentSessionId !== ensuredSessionId) {
                clearPendingAttachment(attachmentSessionId);
              }
            }
            console.log(`[ChatDialog] sendSummonMessage via HTTP completed`);
          })
          .catch((err: unknown) =>
            console.error(`[ChatDialog] sendSummonMessage via HTTP failed:`, err)
          );
      }
    };

    void dispatchSummon();
  }, [
    windowed,
    summonMessage,
    sessionIdForStreams,
    isVoiceMode,
    voiceServerLoopEnabled,
    isWebSocketConnected,
    ensureSessionForVoice,
    sendUserText,
    setLastSummonKey,
    attachmentSessionId,
    clearPendingAttachment,
    getPendingAttachment,
    readAttachmentAsBase64,
    sessionIdForStreams,
    showError,
    t,
  ]);

  const handleAvatarApproveTool = useCallback(() => {
    if (!effectivePendingApproval) {
      return;
    }
    const manualActionId =
      effectivePendingApproval.type === 'manual'
        ? (effectivePendingApproval.manualActions?.[0]?.id ?? undefined)
        : undefined;
    void handleApproveTool(effectivePendingApproval.id, {
      pendingApproval: effectivePendingApproval,
      manualActionId,
    });
  }, [effectivePendingApproval, handleApproveTool]);

  const handleAvatarRejectTool = useCallback(() => {
    if (!effectivePendingApproval) {
      return;
    }
    void requestToolRejection(effectivePendingApproval.id, {
      pendingApproval: effectivePendingApproval,
    });
  }, [effectivePendingApproval, requestToolRejection]);

  const handleAvatarViewApprovalDetails = useCallback(() => {
    if (!effectivePendingApproval) {
      return;
    }
    clearDismissedApproval();
    setShowAvatarApprovalDialog(true);
  }, [clearDismissedApproval, effectivePendingApproval, setShowAvatarApprovalDialog]);

  // Called when avatar finishes walking in and is ready for intro phrase
  // The intro phrase selection and TTS is now handled inside VoiceChatContainer.
  // Sync approval loading state to voiceSessionStore.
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

  const handleReasoningStreamPreview = useCallback(
    (streamId: string) => {
      if (!streamId) {
        return;
      }
      trackChatInteraction('chat_live_stream_opened', {
        source: 'reasoning_preview',
        stream_id: streamId,
      });
      setActiveStreamId(streamId);
    },
    [setActiveStreamId, trackChatInteraction]
  );

  const findAssistantReasoningTarget = useCallback(
    (targetKey?: string | null): AssistantChainMessage | null => {
      if (!collapsedReasoningItems.length) {
        return null;
      }
      if (targetKey) {
        const match = collapsedReasoningItems.find(
          entry =>
            entry.type === 'message' &&
            entry.data?.role === 'assistant' &&
            buildAssistantMessageKey(entry.data as AssistantChainMessage) === targetKey
        );
        if (match) {
          return match.data as AssistantChainMessage;
        }
      }
      for (let i = collapsedReasoningItems.length - 1; i >= 0; i -= 1) {
        const entry = collapsedReasoningItems[i];
        if (entry.type === 'message' && entry.data?.role === 'assistant') {
          return entry.data as AssistantChainMessage;
        }
      }
      return null;
    },
    [collapsedReasoningItems]
  );

  const refreshAssistantReasoningMessages = useCallback(
    (targetKey?: string | null) => {
      const target = findAssistantReasoningTarget(targetKey);
      if (!target) {
        setAssistantReasoningMessages(null);
        return null;
      }
      const chain = buildAssistantDialogChain(target);
      setAssistantReasoningMessages(prev =>
        prev && areAssistantChainsEqual(prev, chain) ? prev : chain
      );
      setAssistantReasoningTargetKey(buildAssistantMessageKey(target));
      return target;
    },
    [findAssistantReasoningTarget]
  );

  const collectVoiceReasoningMessages = useCallback((): AssistantChainMessage[] => {
    const results: AssistantChainMessage[] = [];
    const seen = new Set<string>();
    const addMessage = (message: AssistantChainMessage) => {
      if (!message || message.role !== 'assistant') {
        return;
      }
      const key = buildAssistantMessageKey(message);
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      results.push(message);
    };

    collapsedVoiceReasoningItems.forEach(entry => {
      if (entry.type !== 'message') {
        return;
      }
      const data = entry.data as AssistantChainMessage;
      if (!data || data.role !== 'assistant') {
        return;
      }
      const chain = Array.isArray(
        (data as { __assistantChain?: AssistantChainMessage[] }).__assistantChain
      )
        ? ((data as { __assistantChain?: AssistantChainMessage[] })
            .__assistantChain as AssistantChainMessage[])
        : [data];
      chain.forEach(message => addMessage(message as AssistantChainMessage));
    });

    voiceReasoningToolMessages.forEach(message => addMessage(message));

    return results.sort(
      (a, b) => (toTimestamp(a.timestamp) ?? 0) - (toTimestamp(b.timestamp) ?? 0)
    );
  }, [collapsedVoiceReasoningItems, voiceReasoningToolMessages]);

  useEffect(() => {
    if (!isAssistantReasoningOpen) {
      return;
    }
    // Skip refresh when voice reasoning dialog is open - the voice trigger useEffect
    // below handles that case and sets messages to [] when no target is found.
    // Calling refresh here would override that with null, preventing the dialog from opening.
    if (voiceReasoningDialogOpen) {
      return;
    }
    const target = refreshAssistantReasoningMessages(assistantReasoningTargetKey);
    if (!target) {
      setIsAssistantReasoningOpen(false);
    }
  }, [
    assistantReasoningTargetKey,
    isAssistantReasoningOpen,
    refreshAssistantReasoningMessages,
    collapsedReasoningItems,
    voiceReasoningDialogOpen,
  ]);

  // Reasoning dialog trigger from VoiceChatContainer (via voiceSessionStore)
  useEffect(() => {
    if (!voiceReasoningDialogOpen) return;
    if (isVoiceMode) {
      const allMessages = collectVoiceReasoningMessages();
      setAssistantReasoningMessages(prev =>
        prev && areAssistantChainsEqual(prev, allMessages) ? prev : allMessages
      );
      const nextKey =
        allMessages.length > 0
          ? buildAssistantMessageKey(allMessages[allMessages.length - 1])
          : null;
      setAssistantReasoningTargetKey(prev => (prev === nextKey ? prev : nextKey));
      setIsAssistantReasoningOpen(true);
      requestAnimationFrame(() => {
        const node = assistantReasoningScrollRef.current;
        if (node) {
          node.scrollTop = node.scrollHeight;
        }
      });
      return;
    }
    const target = refreshAssistantReasoningMessages(assistantReasoningTargetKey);
    if (!target) {
      setAssistantReasoningMessages([]);
    }
    setIsAssistantReasoningOpen(true);
    requestAnimationFrame(() => {
      const node = assistantReasoningScrollRef.current;
      if (node) {
        node.scrollTop = node.scrollHeight;
      }
    });
  }, [
    assistantReasoningTargetKey,
    collectVoiceReasoningMessages,
    isVoiceMode,
    refreshAssistantReasoningMessages,
    voiceReasoningDialogOpen,
  ]);

  useEffect(() => {
    if (!isVoiceMode && isAssistantReasoningOpen) {
      setIsAssistantReasoningOpen(false);
    }
  }, [isAssistantReasoningOpen, isVoiceMode]);

  const setCloseResourcesLoading = useCallback(
    (loading: boolean) => {
      if (!settingsSessionId) return;
      updateSettingsSession(settingsSessionId, { closeResourcesLoading: loading });
    },
    [settingsSessionId, updateSettingsSession]
  );

  const { handleCancelTodo, handleAddTodo, handleMarkTodoDone, handleCloseResources } =
    useSessionActions({
      currentSession: currentSession ?? null,
      agentId,
      sessionId,
      sessionProfileIds,
      refreshQueuedMessages,
      abortStreaming,
      showError,
      setCloseResourcesLoading,
    });
  const handleTrackedCancelTodo = useCallback(
    async (todoId: string) => {
      trackChatInteraction('chat_todo_cancel_clicked', {
        todo_id: todoId,
      });
      await handleCancelTodo(todoId);
    },
    [handleCancelTodo, trackChatInteraction]
  );
  const handleTrackedMarkTodoDone = useCallback(
    async (todoId: string) => {
      trackChatInteraction('chat_todo_mark_done_clicked', {
        todo_id: todoId,
      });
      await handleMarkTodoDone(todoId);
    },
    [handleMarkTodoDone, trackChatInteraction]
  );
  const handleTrackedAddTodo = useCallback(
    async (content: string) => {
      trackChatInteraction('chat_todo_added', {
        todo_length: content.trim().length,
      });
      await handleAddTodo(content);
    },
    [handleAddTodo, trackChatInteraction]
  );

  const loadPublishAgent = useCallback(async (): Promise<ApiAgent | null> => {
    if (!currentSession?.agentId && !agentId) {
      showError(t('chat.dialogErrors.unableLoadAgentDetailsForPublishing'));
      return null;
    }
    try {
      const targetAgentId = currentSession?.agentId ?? agentId;
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'get', agentId: targetAgentId },
        x_aglit_ai_tool_reason: `UI: Get agent ${targetAgentId}`,
      });
      const agentData = result.data?.agent;
      if (!result.success || !agentData?.id) {
        throw new Error(result.error || 'Failed to load agent');
      }
      return agentData as ApiAgent & { id: string };
    } catch (error) {
      console.error('❌ Failed to open publish dialog', error);
      showError(t('chat.dialogErrors.unableOpenPublishDialog'));
      return null;
    }
  }, [agentId, currentSession?.agentId, showError]);

  // Note: handleSaveChatTitle is now provided by useChatTitleRename hook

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
        clearDismissedApproval();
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

  const handleTtsVolumeChange = useCallback(
    (value: number) => {
      const clamped = Math.min(1, Math.max(0, value));
      setTTSVolume(clamped);
    },
    [setTTSVolume]
  );

  // Register approval handlers for voice session
  // These handlers are called from VoiceChatContainer via useApprovalHandlers hook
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

  // Note: handleToggleMessageCollapsed, handleToggleToolExpanded, handleToggleArgsExpanded
  // callbacks moved to useTextChatTimelineController hook inside TextChatTimeline

  const hasStreamingOutput = useMemo(() => {
    if (!streamingOutput) {
      return false;
    }
    const pendingMessages = Array.isArray((streamingOutput as any).messages)
      ? (streamingOutput as any).messages.filter((entry: any) => entry?.role === 'assistant')
      : [];
    const pendingTools = Array.isArray((streamingOutput as any).toolExecutions)
      ? (streamingOutput as any).toolExecutions
      : [];
    return pendingMessages.length > 0 || pendingTools.length > 0;
  }, [streamingOutput]);

  useEffect(() => {
    if (!timelineContainerRef.current) {
      return;
    }

    const container = timelineContainerRef.current;
    const { scrollTop, scrollHeight, clientHeight } = container;
    const atBottom = scrollTop >= scrollHeight - clientHeight - 12;

    if (hasStreamingOutput || loading) {
      const behavior = atBottom ? 'smooth' : 'auto';
      container.scrollTo({
        top: container.scrollHeight,
        behavior,
      });
      return;
    }

    if (!atBottom) {
      return;
    }

    container.scrollTop = container.scrollHeight;
  }, [timelineItems, hasStreamingOutput, loading]);

  const handleSend = useCallback(async () => {
    // E2E Frontend timing - mark the exact moment user clicks Send/presses Enter
    const sendButtonPressedAt = performance.now();
    console.log(`⏱️ [FE:TIMING] Send button pressed at ${new Date().toISOString()}`);
    // Store in window for downstream timing comparisons
    (window as any).__lastSendPressedAt = sendButtonPressedAt;
    (window as any).__firstOutputLogged = false; // Reset for new message
    (window as any).__firstTextDeltaLogged = false; // Reset text delta timing

    const trimmedMessage = message.trim();
    const pendingAttachment = getPendingAttachment(attachmentSessionId);
    const pendingApproval = visiblePendingApproval ?? effectivePendingApproval ?? null;
    const canSubmitPendingApprovalMessage = Boolean(pendingApproval && trimmedMessage);

    if (!canSend && !canSubmitPendingApprovalMessage) {
      return;
    }

    if (pendingApproval && trimmedMessage) {
      if (pendingAttachment) {
        showError('Attachments are not supported while a tool approval is pending.');
        return;
      }
      if (isVoiceMode) {
        stopTTSPlayback();
        if (lastUserMessageTimerRef.current) {
          clearTimeout(lastUserMessageTimerRef.current);
        }
        setLastUserMessage(trimmedMessage);
        if (voiceStoreSessionId) {
          storeSetLastUserMessage(voiceStoreSessionId, trimmedMessage);
        }
        lastUserMessageTimerRef.current = setTimeout(() => {
          setLastUserMessage(null);
        }, 5000);
      }
      console.log('[ChatDialog] Treating typed message as tool rejection', {
        sessionId: sessionIdForStreams ?? currentSession?.id ?? sessionId ?? null,
        approvalId: pendingApproval.id,
        approvalTool:
          pendingApproval.tool?.name ?? pendingApproval.tool?.presentation?.resolvedToolId,
      });
      const followUpText = trimmedMessage;
      setMessage('');
      clearPendingAttachment(attachmentSessionId);
      // Reject first, then continue with the typed message as a normal user follow-up.
      const rejected = await handleRejectTool(pendingApproval.id, undefined, pendingApproval);
      if (rejected) {
        clearStickyApproval();
        setSuppressedPendingApprovalId(prev =>
          prev === pendingApproval.id ? prev : pendingApproval.id
        );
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
                agentName: agent?.name ?? agentId,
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

    // While a run is active, Enter/send should queue a follow-up message instead of
    // starting a fresh turn. Pending approvals are handled above as rejection text.
    if (trimmedMessage && isChatActive && !isConnectionDegraded && !pendingAttachment) {
      if (isVoiceMode) {
        // Mirror spoken-message UX in voice mode: show typed text bubble immediately.
        stopTTSPlayback();
        if (lastUserMessageTimerRef.current) {
          clearTimeout(lastUserMessageTimerRef.current);
        }
        setLastUserMessage(trimmedMessage);
        if (voiceStoreSessionId) {
          storeSetLastUserMessage(voiceStoreSessionId, trimmedMessage);
        }
        lastUserMessageTimerRef.current = setTimeout(() => {
          setLastUserMessage(null);
        }, 5000);
      }
      trackChatInteraction('chat_follow_up_queued', {
        source: 'send_during_active_run',
        message_length: trimmedMessage.length,
      });
      await handleQueuePendingMessage();
      return;
    }

    let attachmentPayloads: AttachmentPayload[] = [];

    if (pendingAttachment) {
      try {
        const base64 = await readAttachmentAsBase64(pendingAttachment.file);
        const primaryAttachmentPayload: AttachmentPayload = {
          ...pendingAttachment,
          name: pendingAttachment.name || pendingAttachment.file.name || 'attachment',
          mimeType:
            pendingAttachment.mimeType || pendingAttachment.file.type || 'application/octet-stream',
          size: pendingAttachment.size ?? pendingAttachment.file.size,
          base64,
          localUri: pendingAttachment.previewUrl ?? undefined,
        };
        attachmentPayloads = [primaryAttachmentPayload];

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
      } catch (error) {
        console.error('❌ [ChatDialog] Failed to read attachment:', error);
        showError(t('chat.dialogErrors.failedPrepareAttachment'));
        return;
      }
    }

    if (trimmedMessage.includes('67')) {
      setWaveSignal(prev => prev + 1);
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

    // Show user message briefly in avatar mode (like voice transcription)
    if (isVoiceMode && trimmedMessage) {
      // Interrupt any ongoing TTS playback when user sends a text message
      stopTTSPlayback();
      // Clear any existing timer
      if (lastUserMessageTimerRef.current) {
        clearTimeout(lastUserMessageTimerRef.current);
      }
      setLastUserMessage(trimmedMessage);
      // Clear after 5 seconds
      lastUserMessageTimerRef.current = setTimeout(() => {
        setLastUserMessage(null);
      }, 5000);
      if (voiceStoreSessionId) {
        storeSetLastUserMessage(voiceStoreSessionId, trimmedMessage);
      }
      const queuedSessionId = sessionIdForStreams ?? null;
      if (queuedSessionId) {
        appendQueuedMessageLocally(trimmedMessage, queuedSessionId);
      }
    }

    setUserMessageSentCounter(prev => prev + 1);
    // Clear attachment immediately for responsive UI feedback - payload is already captured
    clearPendingAttachment(attachmentSessionId);

    console.log(
      `⏱️ [FE:TIMING] Pre-send setup: ${(performance.now() - sendButtonPressedAt).toFixed(0)}ms`
    );

    // In voice mode, route through appropriate path for TTS
    if (isVoiceMode && trimmedMessage && attachmentPayloads.length === 0) {
      setMessage('');
      if (voiceServerLoopEnabled) {
        // Voice server loop handles TTS via websocket - send text message through WS
        // Also update local store for UI display (same as voice transcription path)
        const activeSessionId = sessionIdForStreams ?? null;
        if (activeSessionId) {
          markSessionActive(activeSessionId, {
            agentId,
            agentName: agent?.name ?? agentId,
            lastActivity: Date.now(),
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
        // HTTP path with voiceMode flag - client-side TTS queueing handles speech
        await sendVoiceMessage(trimmedMessage);
      }
    } else {
      await handleSendMessage(
        attachmentPayloads.length > 0 ? { attachments: attachmentPayloads } : undefined
      );
    }
  }, [
    canSend,
    message,
    handleSendMessage,
    sendVoiceMessage,
    sendTextMessage,
    sendTextMessageViaWs,
    voiceServerLoopEnabled,
    currentSession?.id,
    sessionId,
    sessionIdForStreams,
    agentId,
    agent?.name,
    markSessionActive,
    updateLocalSessionContext,
    attachmentSessionId,
    clearPendingAttachment,
    getPendingAttachment,
    readAttachmentAsBase64,
    showError,
    isVoiceMode,
    stopTTSPlayback,
    appendQueuedMessageLocally,
    effectivePendingApproval,
    visiblePendingApproval,
    handleRejectTool,
    acknowledgeApprovalResolution,
    handleQueuePendingMessage,
    isChatActive,
    isConnectionDegraded,
    clearStickyApproval,
    setSuppressedPendingApprovalId,
    lastUserMessageTimerRef,
    storeSetLastUserMessage,
    voiceStoreSessionId,
    trackChatInteraction,
  ]);

  const handleQueue = useCallback(async () => {
    const trimmedMessage = message.trim();
    if (trimmedMessage.length > 0) {
      trackChatInteraction('chat_follow_up_queued', {
        source: 'queue_button',
        message_length: trimmedMessage.length,
      });
    }
    await handleQueueMessage();
  }, [handleQueueMessage, message, trackChatInteraction]);

  const handleOpenTodoDialog = useCallback(() => {
    trackChatInteraction('chat_queue_dialog_opened', {
      source: 'voice_container',
    });
    void refreshQueuedMessages();
    setTodoDialogSignal(prev => prev + 1);
  }, [refreshQueuedMessages, trackChatInteraction]);
  useEffect(() => {
    if (!voiceSessionId) {
      lastHandledTodoDialogOpenRequestRef.current = 0;
      return;
    }
    if (
      textTimelineTodoDialogOpenRequestNonce <=
      lastHandledTodoDialogOpenRequestRef.current
    ) {
      return;
    }
    lastHandledTodoDialogOpenRequestRef.current = textTimelineTodoDialogOpenRequestNonce;
    handleOpenTodoDialog();
  }, [voiceSessionId, textTimelineTodoDialogOpenRequestNonce, handleOpenTodoDialog]);

  const queueDisabled = queueing || message.trim().length === 0;

  const startVoiceSession = useCallback(async () => {
    if (recordingState !== 'idle' && recordingState !== 'error') {
      return;
    }

    // Prevent rapid toggles from causing race conditions
    if (voiceModeTransitioningRef.current) {
      return;
    }

    if (recordingState === 'error') {
      setIdle();
    }

    if (!agentId || agentId.trim().length === 0) {
      console.error('❌ [startVoiceSession] Cannot start voice chat - no agentId');
      showError('Cannot start voice chat: No agent selected');
      return;
    }

    voiceModeTransitioningRef.current = true;
    try {
      if (!isVoiceMode) {
        if (mode !== 'voice') {
          skipIntroOnToggleRef.current = true;
        }
        setIsVoiceMode(true);
      }
      const ensuredSessionId = await ensureSessionForVoice();
      if (!ensuredSessionId) {
        showError('Cannot start voice chat: session init failed');
        if (mode !== 'voice') {
          setIsVoiceMode(false);
        }
        return;
      }
      setPreferredUIMode('voice').catch(err => {
        console.warn('[ChatDialog] Failed to persist UI mode preference:', err);
      });
      setVoiceTranscription(null);
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
        voiceTranscriptionTimerRef.current = null;
      }
      if (windowed) {
        // Pass the ensured session ID directly to avoid race condition
        // where React hasn't re-rendered yet with the new sessionId prop
        await startRecording(ensuredSessionId);
      } else if (!hasElectronOverlay) {
        // Remote chat and non-overlay contexts need to start capture here.
        await startRecording(ensuredSessionId);
      }
    } catch (error) {
      console.error('❌ Failed to start live chat:', error);
      showError(`Failed to start live chat: ${error}`);
      if (mode !== 'voice') {
        setIsVoiceMode(false);
      }
    } finally {
      voiceModeTransitioningRef.current = false;
    }
  }, [
    agentId,
    isVoiceMode,
    recordingState,
    ensureSessionForVoice,
    mode,
    setPreferredUIMode,
    setIsVoiceMode,
    setVoiceTranscription,
    setIdle,
    showError,
    startRecording,
    hasElectronOverlay,
    windowed,
  ]);

  const stopVoiceSession = useCallback(async () => {
    // Prevent rapid toggles from causing race conditions
    if (voiceModeTransitioningRef.current) {
      return;
    }

    voiceModeTransitioningRef.current = true;
    try {
      if (recordingState === 'recording' || recordingState === 'connecting') {
        await stopRecording();
      }
      stopTTSPlayback();
      setVoiceTranscription(null);
      if (voiceTranscriptionTimerRef.current) {
        clearTimeout(voiceTranscriptionTimerRef.current);
        voiceTranscriptionTimerRef.current = null;
      }
      voiceModeOverrideRef.current = { value: false, timestamp: Date.now() };
      setIsVoiceMode(false);
      setPreferredUIMode('text').catch(err => {
        console.warn('[ChatDialog] Failed to persist UI mode preference:', err);
      });
    } catch (error) {
      console.error('❌ Failed to stop live chat:', error);
      setIsVoiceMode(false);
    } finally {
      voiceModeTransitioningRef.current = false;
      setIdle();
    }
  }, [
    recordingState,
    stopRecording,
    stopTTSPlayback,
    setVoiceTranscription,
    setIsVoiceMode,
    setPreferredUIMode,
    setIdle,
  ]);

  // Voice start/stop requests set by ChatInputPanel via store triggers
  useEffect(() => {
    if (!voiceSessionId) return;
    if (voiceCommand === 'start') {
      console.log('[ChatDialog] voiceCommand=start', {
        voiceSessionId,
        recordingState,
        isVoiceMode,
      });
      void startVoiceSession();
      clearVoiceCommand(voiceSessionId);
    } else if (voiceCommand === 'stop') {
      console.log('[ChatDialog] voiceCommand=stop', {
        voiceSessionId,
        recordingState,
        isVoiceMode,
      });
      void stopVoiceSession();
      clearVoiceCommand(voiceSessionId);
    }
  }, [startVoiceSession, stopVoiceSession, voiceSessionId, voiceCommand, clearVoiceCommand]);

  // Dictation mode (text mode mic input - transcription appends to input field)
  const startDictation = useCallback(async () => {
    if (recordingState !== 'idle') {
      return;
    }
    try {
      const ensuredSessionId = await ensureSessionForVoice();
      if (!ensuredSessionId) {
        console.warn('[ChatDialog] Dictation start skipped: no session available');
        return;
      }
      // Set dictating state but NOT voice mode - transcription will append to input
      setDictating(ensuredSessionId, true);
      await startRecording(ensuredSessionId);
    } catch (error) {
      console.error('❌ Failed to start dictation:', error);
      if (sessionIdForStreams) {
        setDictating(sessionIdForStreams, false);
      }
    }
  }, [recordingState, ensureSessionForVoice, setDictating, startRecording, sessionIdForStreams]);

  const stopDictation = useCallback(async () => {
    try {
      if (recordingState === 'recording' || recordingState === 'connecting') {
        await stopRecording();
      }
      if (sessionIdForStreams) {
        setDictating(sessionIdForStreams, false);
      }
    } catch (error) {
      console.error('❌ Failed to stop dictation:', error);
    } finally {
      setIdle();
    }
  }, [recordingState, sessionIdForStreams, setDictating, stopRecording, setIdle]);

  // Dictation start/stop requests set by ChatInputPanel via store triggers
  useEffect(() => {
    if (!voiceSessionId) return;
    if (dictationCommand === 'start') {
      void startDictation();
      clearDictationCommand(voiceSessionId);
    } else if (dictationCommand === 'stop') {
      void stopDictation();
      clearDictationCommand(voiceSessionId);
    }
  }, [startDictation, stopDictation, voiceSessionId, dictationCommand, clearDictationCommand]);

  // Simple mic toggle for windowed mode - currently unused but may be needed later
  // See useVoiceService for mic control

  useEffect(() => {
    if (!isOpen) {
      autoSpeakStartRef.current = false;
      return;
    }

    // Only auto-start voice when explicitly opened in voice mode
    // Don't reset isVoiceMode here - it may have been restored from session context
    if (mode !== 'voice') {
      autoSpeakStartRef.current = false;
      return;
    }

    // Wait for agentId to be loaded before auto-starting voice chat
    if (!agentId || agentId.trim().length === 0) {
      return;
    }

    if (!autoSpeakStartRef.current && recordingState === 'idle') {
      autoSpeakStartRef.current = true;
      void startVoiceSession();
    }
  }, [agentId, isOpen, mode, recordingState, startVoiceSession]);

  useEffect(() => {
    const shouldSkip = isVoiceMode && mode !== 'voice';
    if (shouldSkip) {
      skipIntroOnToggleRef.current = true;
    }
    if (!isVoiceMode) {
      skipIntroOnToggleRef.current = false;
    }
  }, [isVoiceMode, mode]);

  // Handler for header mic button - toggles mute state, doesn't exit avatar mode
  const handleHeaderMicToggle = useCallback(async () => {
    if (isMicMuted || recordingState === 'idle') {
      // Unmute / Resume recording
      try {
        setIsMicMuted(false);
        await startRecording();
      } catch (error) {
        console.error('Failed to resume recording:', error);
      }
    } else if (recordingState === 'recording' || recordingState === 'connecting') {
      // Mute (stop sending audio but stay in avatar mode)
      try {
        setIsMicMuted(true);
        await stopRecording();
      } catch (error) {
        console.error('Failed to mute recording:', error);
      }
    }
  }, [isMicMuted, recordingState, startRecording, stopRecording]);

  // Handler to pop out to overlay window
  const handlePopOutToOverlay = useCallback(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            enable?: (
              agentId: string,
              sessionId: string | null,
              mode: 'text' | 'voice',
              initialData?: {
                agentName?: string;
                introductionPhrases?: string[];
                examplePhrases?: string[];
              }
            ) => Promise<{ success: boolean; windowKey?: string }>;
          };
        };
      }
    ).electronAPI;

    if (electronAPI?.avatarMode?.enable) {
      console.log('[ChatDialog] Popping out to overlay:', agentId, mode);
      electronAPI.avatarMode
        .enable(agentId, sessionId ?? null, mode, {
          agentName: agent?.name,
          introductionPhrases: suggestedPhrases?.introductionPhrase
            ? [suggestedPhrases.introductionPhrase, ...(agent?.introductionPhrases ?? [])]
            : agent?.introductionPhrases,
          examplePhrases: examplePhrases,
        })
        .then(result => {
          if (result.success) {
            console.log('[ChatDialog] Overlay enabled, windowKey:', result.windowKey);
            setAvatarOverlayActive(true);
          }
        })
        .catch(err => {
          console.warn('[ChatDialog] Failed to pop out to overlay:', err);
        });
    }
  }, [
    agentId,
    sessionId,
    mode,
    agent?.name,
    agent?.introductionPhrases,
    suggestedPhrases?.introductionPhrase,
    examplePhrases,
  ]);

  // Deduplicate streams by highest-priority identity: tab -> window -> app.
  const orderedStreams = useMemo(() => {
    const normalizeIdentityValue = (value: unknown): string | null => {
      if (typeof value === 'number' && Number.isFinite(value)) {
        return String(Math.trunc(value));
      }
      if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
      }
      return null;
    };

    const isBrowserLikeStream = (stream: (typeof liveStreams)[number]): boolean => {
      const streamType = typeof stream.type === 'string' ? stream.type.toLowerCase() : '';
      if (streamType === 'browser') {
        return true;
      }
      const appId = normalizeIdentityValue(stream.appId)?.toLowerCase() ?? '';
      return (
        appId.includes('chrome') ||
        appId.includes('safari') ||
        appId.includes('firefox') ||
        appId.includes('edge') ||
        appId.includes('brave') ||
        appId.includes('opera') ||
        appId.includes('browser')
      );
    };

    const resolveTabIdentity = (stream: (typeof liveStreams)[number]): string | null => {
      const rawTabId = normalizeIdentityValue(stream.tabId);
      if (rawTabId) {
        const tabMatch = rawTabId.match(/tab:(\d+)/i);
        return tabMatch?.[1] ?? rawTabId;
      }

      const rawWindowId = normalizeIdentityValue(stream.windowId);
      if (rawWindowId && /^\d+$/.test(rawWindowId) && isBrowserLikeStream(stream)) {
        return rawWindowId;
      }

      const rawStreamId =
        typeof stream.streamId === 'string' ? stream.streamId.trim() : String(stream.streamId);
      if (!rawStreamId) {
        return null;
      }

      const streamTabMatch = rawStreamId.match(/tab:(\d+)(?::|$)/i);
      if (streamTabMatch?.[1]) {
        return streamTabMatch[1];
      }

      if (/^\d+$/.test(rawStreamId) && isBrowserLikeStream(stream)) {
        return rawStreamId;
      }

      return null;
    };

    const resolveWindowIdentity = (stream: (typeof liveStreams)[number]): string | null => {
      const rawWindowId =
        typeof stream.windowId === 'string'
          ? stream.windowId.trim()
          : typeof stream.windowId === 'number'
            ? String(stream.windowId)
            : '';
      if (rawWindowId) {
        return `window:${rawWindowId}`;
      }

      const rawStreamId =
        typeof stream.streamId === 'string' ? stream.streamId.trim() : String(stream.streamId);
      if (!rawStreamId) {
        return null;
      }

      const windowMatch = rawStreamId.match(/window:(\d+)(?::|$)/i);
      if (windowMatch?.[1]) {
        return `window:${windowMatch[1]}`;
      }

      const directNumericMatch = rawStreamId.match(/^(\d+)$/);
      if (directNumericMatch?.[1]) {
        return `window:${directNumericMatch[1]}`;
      }

      return null;
    };

    const resolveAppIdentity = (stream: (typeof liveStreams)[number]): string | null => {
      const appId = normalizeIdentityValue(stream.appId);
      return appId ? appId.toLowerCase() : null;
    };

    const resolvePriorityIdentityKey = (stream: (typeof liveStreams)[number]): string | null => {
      const tabKey = resolveTabIdentity(stream);
      if (tabKey) {
        return `tab:${tabKey}`;
      }
      const windowKey = resolveWindowIdentity(stream);
      if (windowKey) {
        return windowKey;
      }
      const appKey = resolveAppIdentity(stream);
      if (appKey) {
        return `app:${appKey}`;
      }
      return null;
    };

    // Deduplicate by session-qualified stream key (defensive check).
    // Some providers can reuse numeric streamIds across sessions.
    const seenStreamKeys = new Set<string>();
    const dedupedStreams = liveStreams.filter(stream => {
      const sessionKey = stream.sessionId ?? 'unknown-session';
      const streamKey = `${sessionKey}:${stream.streamId}`;
      if (seenStreamKeys.has(streamKey)) {
        console.warn(`[ChatDialog] Duplicate stream key detected: ${streamKey}`);
        return false;
      }
      seenStreamKeys.add(streamKey);
      return true;
    });

    const normalizedStreams: typeof liveStreams = [];
    const identityKeyIndex = new Map<string, number>();
    dedupedStreams.forEach(stream => {
      const identityKey = resolvePriorityIdentityKey(stream);
      if (!identityKey) {
        normalizedStreams.push(stream);
        return;
      }
      const existingIndex = identityKeyIndex.get(identityKey);
      if (existingIndex === undefined) {
        identityKeyIndex.set(identityKey, normalizedStreams.length);
        normalizedStreams.push(stream);
        return;
      }
      const existingStream = normalizedStreams[existingIndex];
      const existingRecency = resolveStreamEntryRecency(existingStream);
      const candidateRecency = resolveStreamEntryRecency(stream);
      const existingFrames = existingStream.frames?.length ?? 0;
      const candidateFrames = stream.frames?.length ?? 0;

      const preferCandidate =
        (candidateFrames > existingFrames && candidateFrames > 0) ||
        (candidateFrames > 0 && existingFrames === 0) ||
        (candidateFrames === existingFrames && candidateRecency > existingRecency);

      if (preferCandidate) {
        normalizedStreams[existingIndex] = stream;
      }
    });

    const sorted = normalizedStreams.sort((a, b) => {
      const aTime = resolveStreamEntryRecency(a);
      const bTime = resolveStreamEntryRecency(b);
      return bTime - aTime;
    });
    chatDialogStreamLog('[ChatDialog] orderedStreams', {
      count: sorted.length,
      streamIds: sorted.map(s => s.streamId),
    });
    return sorted;
  }, [liveStreams]);

  // Handle pending expanded stream
  useEffect(() => {
    const pendingStreamId = pendingExpandedStreamRef.current;
    if (!pendingStreamId) {
      return;
    }
    const match = orderedStreams.find(s => s.streamId === pendingStreamId);
    if (match) {
      chatDialogStreamLog('[ChatDialog] Setting activeStreamId', {
        streamId: match.streamId,
      });
      setActiveStreamId(match.streamId);
      pendingExpandedStreamRef.current = null;
    }
  }, [orderedStreams]);

  const visibleStreams = useMemo(() => {
    chatDialogStreamLog('[ChatDialog] visibleStreams', {
      total: orderedStreams.length,
      visible: orderedStreams.length,
    });
    return orderedStreams;
  }, [orderedStreams]);

  const visualStreams = useMemo(() => {
    return orderedStreams.filter(stream => {
      if (isTerminalStream(stream) || isFileStream(stream)) return false;
      return getVisualFrames(stream).length > 0;
    });
  }, [orderedStreams]);

  const desktopStream = useMemo(() => {
    const candidates = orderedStreams.filter(isDesktopStream);
    if (candidates.length === 0) return null;
    return candidates.find(isStreamRunning) ?? candidates[0];
  }, [orderedStreams]);

  const [computerDialogOpen, setComputerDialogOpen] = useState(false);
  const [terminalDialogOpen, setTerminalDialogOpen] = useState(false);
  const [startingPublicDesktopStream, setStartingPublicDesktopStream] = useState(false);
  const [publicDesktopStreamError, setPublicDesktopStreamError] = useState<string | null>(null);
  const publicDesktopAutostartSessionRef = useRef<string | null>(null);

  const pendingDesktopOpenRef = useRef(false);
  const pendingDesktopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const startDesktopStream = useCallback(
    async ({
      targetSessionId,
      reason,
      announceErrors = true,
    }: {
      targetSessionId: string;
      reason: string;
      announceErrors?: boolean;
    }): Promise<boolean> => {
      if (!allowSessionActions) {
        const message = t('chat.desktopMirroring.desktopAccessUnavailable');
        if (isPublicLayout) {
          setPublicDesktopStreamError(message);
        }
        if (announceErrors) {
          showInfo(message);
        }
        return false;
      }

      if (isPublicLayout) {
        setStartingPublicDesktopStream(true);
        setPublicDesktopStreamError(null);
        requestWebRtcRetryForStream(
          getWebRtcLiveStreamKey(targetSessionId, desktopStream?.streamId ?? 'display-1')
        );
      }

      try {
        const result = await executeTool({
          toolName: 'p1_desktop',
          args: {
            action: 'view',
            appId: 'desktop',
            display: 1,
            visionMode: 'skip',
            fast: true,
            ...(isPublicLayout ? { streamTransport: 'webrtc' } : {}),
          },
          agentId: agentId ?? undefined,
          sessionId: targetSessionId,
          x_aglit_ai_tool_reason: reason,
          userInitiated: true,
        });

        if (!result.success) {
          const message = result.error || t('chat.desktopMirroring.unableStartDesktopStream');
          if (isPublicLayout) {
            setPublicDesktopStreamError(message);
          }
          if (announceErrors) {
            showInfo(message);
          }
          return false;
        }

        if (isPublicLayout) {
          setPublicDesktopStreamError(null);
        }
        return true;
      } catch (error) {
        console.warn('[ChatDialog] Failed to start desktop stream:', error);
        const message = t('chat.desktopMirroring.unableStartDesktopStreamAskAgent');
        if (isPublicLayout) {
          setPublicDesktopStreamError(message);
        }
        if (announceErrors) {
          showInfo(message);
        }
        return false;
      } finally {
        if (isPublicLayout) {
          setStartingPublicDesktopStream(false);
        }
      }
    },
    [
      agentId,
      allowSessionActions,
      desktopStream?.streamId,
      executeTool,
      isPublicLayout,
      showInfo,
      t,
    ]
  );

  useEffect(() => {
    if (!pendingDesktopOpenRef.current) return;
    if (!desktopStream) return;
    const targetSessionId =
      desktopStream.sessionId ?? sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? null;
    if (!targetSessionId) return;
    if (!computerDialogOpen) {
      openLiveStreamWithTracking(targetSessionId, desktopStream.streamId, 'computer_button');
    }
    pendingDesktopOpenRef.current = false;
    if (pendingDesktopTimeoutRef.current) {
      clearTimeout(pendingDesktopTimeoutRef.current);
      pendingDesktopTimeoutRef.current = null;
    }
  }, [
    computerDialogOpen,
    desktopStream,
    openLiveStreamWithTracking,
    sessionForTimeline.id,
    sessionId,
    sessionIdForStreams,
  ]);

  useEffect(() => {
    return () => {
      if (pendingDesktopTimeoutRef.current) {
        clearTimeout(pendingDesktopTimeoutRef.current);
        pendingDesktopTimeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isPublicLayout) {
      return;
    }
    const targetSessionId =
      resolveStreamSessionId(sessionIdForStreams, sessionForTimeline.id, sessionId) ?? null;
    if (!targetSessionId) {
      return;
    }
    if (desktopStream?.streamId) {
      if (!activeStreamId) {
        setActiveStreamId(desktopStream.streamId);
      }
      publicDesktopAutostartSessionRef.current = targetSessionId;
      return;
    }
    if (startingPublicDesktopStream) {
      return;
    }
    if (publicDesktopAutostartSessionRef.current === targetSessionId) {
      return;
    }
    publicDesktopAutostartSessionRef.current = targetSessionId;
    void startDesktopStream({
      targetSessionId,
      reason: 'UI: Auto-start remote workspace desktop stream',
      announceErrors: false,
    });
  }, [
    activeStreamId,
    desktopStream?.streamId,
    isPublicLayout,
    sessionForTimeline.id,
    sessionId,
    sessionIdForStreams,
    setActiveStreamId,
    startDesktopStream,
    startingPublicDesktopStream,
  ]);

  const handleOpenComputer = useCallback(async () => {
    const ensuredSessionId =
      resolveStreamSessionId(sessionIdForStreams, sessionForTimeline.id, sessionId) ??
      (await ensureSessionForVoice());
    const targetSessionId = ensuredSessionId ?? null;
    if (!targetSessionId) {
      showInfo(t('chat.desktopMirroring.noActiveSessionOpenComputer'));
      return;
    }

    if (isPublicLayout) {
      if (desktopStream?.streamId) {
        openLiveStreamWithTracking(
          desktopStream.sessionId ?? targetSessionId,
          desktopStream.streamId,
          'computer_button'
        );
        setPublicDesktopStreamError(null);
        return;
      }

      publicDesktopAutostartSessionRef.current = targetSessionId;
      await startDesktopStream({
        targetSessionId,
        reason: 'UI: Open computer stream',
        announceErrors: true,
      });
      return;
    }

    setComputerDialogOpen(true);
    if (desktopStream) {
      return;
    }
    if (!allowSessionActions) {
      showInfo(t('chat.desktopMirroring.desktopAccessUnavailable'));
      return;
    }

    pendingDesktopOpenRef.current = true;
    if (pendingDesktopTimeoutRef.current) {
      clearTimeout(pendingDesktopTimeoutRef.current);
    }
    pendingDesktopTimeoutRef.current = setTimeout(() => {
      if (!pendingDesktopOpenRef.current) return;
      pendingDesktopOpenRef.current = false;
      showInfo(t('chat.desktopMirroring.desktopStreamDidNotStart'));
    }, 7000);
    const started = await startDesktopStream({
      targetSessionId,
      reason: 'UI: Open computer stream',
      announceErrors: true,
    });
    if (!started) {
      pendingDesktopOpenRef.current = false;
      if (pendingDesktopTimeoutRef.current) {
        clearTimeout(pendingDesktopTimeoutRef.current);
        pendingDesktopTimeoutRef.current = null;
      }
    }
  }, [
    allowSessionActions,
    desktopStream,
    ensureSessionForVoice,
    openLiveStreamWithTracking,
    sessionForTimeline.id,
    sessionId,
    sessionIdForStreams,
    startDesktopStream,
    showInfo,
    isPublicLayout,
    setPublicDesktopStreamError,
    t,
  ]);

  const handleOpenTerminal = useCallback(async () => {
    const ensuredSessionId =
      resolveStreamSessionId(sessionIdForStreams, sessionForTimeline.id, sessionId) ??
      (await ensureSessionForVoice());
    const targetSessionId = ensuredSessionId ?? null;
    if (!targetSessionId) {
      showInfo(t('chat.terminalMirroring.noActiveSessionOpenTerminal'));
      return;
    }
    setTerminalDialogOpen(true);
    if (!allowSessionActions) {
      showInfo(t('chat.terminalMirroring.terminalAccessUnavailable'));
    }
  }, [
    allowSessionActions,
    ensureSessionForVoice,
    sessionForTimeline.id,
    sessionId,
    sessionIdForStreams,
    showInfo,
    t,
  ]);

  const dockStreamsAvailable = visibleStreams.length > 0;

  useEffect(() => {
    if (!windowed || !isOpen) {
      return;
    }

    const api = (
      window as {
        avatarOverlayAPI?: { closeStreamDock?: () => Promise<{ success: boolean }> };
      }
    ).avatarOverlayAPI;

    if (api?.closeStreamDock) {
      void api.closeStreamDock();
    }
  }, [isOpen, windowed]);

  // Composer/stop state must follow the same session key used by stream/tool routing.
  const effectiveSessionId = sessionIdForStreams ?? currentSession?.id ?? sessionId ?? null;
  const activeSessionEntry = useSessionStreamingStore(state =>
    effectiveSessionId ? state.activeSessions[effectiveSessionId] : undefined
  );
  const streamKeySessionEntry = useSessionStreamingStore(state =>
    sessionIdForStreams ? state.activeSessions[sessionIdForStreams] : undefined
  );
  const sessionIsActive = useMemo(
    () => (effectiveSessionId ? isSessionActive(effectiveSessionId) : false),
    [effectiveSessionId, isSessionActive]
  );
  const hasPendingApprovalHint =
    effectivePendingApproval?.status === 'pending' ||
    activeSessionEntry?.hasPendingApproval === true ||
    streamKeySessionEntry?.hasPendingApproval === true;
  const streamSessionActive =
    streamKeySessionEntry?.status === 'active' ||
    streamKeySessionEntry?.hasPendingApproval === true;
  // When a session is explicitly waiting on the user, never keep surfacing Stop
  // just because a stale loading or active-session signal is still settling in.
  const hasActiveRunSignals =
    !awaitingUserMessage &&
    Boolean(
      loading || hasPendingApprovalHint || sessionIsActive || streamSessionActive || isChatActive
    );
  const stopAvailable = !wasManuallyStoppedSession && hasActiveRunSignals;

  useEffect(() => {
    if (!ENABLE_SESSION_DEBUG_LOGS) {
      return;
    }
    const normalizedStreamSessionId = sessionIdForStreams ?? null;
    const normalizedEffectiveSessionId = effectiveSessionId ?? null;
    const hasSessionRoutingMismatch =
      normalizedStreamSessionId !== null &&
      normalizedEffectiveSessionId !== null &&
      normalizedStreamSessionId !== normalizedEffectiveSessionId;
    if (!hasSessionRoutingMismatch) {
      return;
    }
    sessionDebugLog(() => [
      '[ChatDialog] Session routing mismatch affecting composer state',
      {
        streamSessionId: normalizedStreamSessionId,
        effectiveSessionId: normalizedEffectiveSessionId,
        streamEntry: streamKeySessionEntry
          ? {
              status: streamKeySessionEntry.status ?? null,
              isStreaming: streamKeySessionEntry.isStreaming ?? null,
              hasPendingApproval: streamKeySessionEntry.hasPendingApproval ?? null,
              lastActivity: streamKeySessionEntry.lastActivity ?? null,
            }
          : null,
        effectiveEntry: activeSessionEntry
          ? {
              status: activeSessionEntry.status ?? null,
              isStreaming: activeSessionEntry.isStreaming ?? null,
              hasPendingApproval: activeSessionEntry.hasPendingApproval ?? null,
              lastActivity: activeSessionEntry.lastActivity ?? null,
            }
          : null,
        sessionIsActive,
        stopAvailable,
        isChatActive,
        loading,
      },
    ]);
  }, [
    activeSessionEntry,
    effectiveSessionId,
    isChatActive,
    loading,
    sessionIdForStreams,
    sessionIsActive,
    stopAvailable,
    streamKeySessionEntry,
  ]);
  const showQueuePendingButton = Boolean(
    visiblePendingApproval?.status !== 'pending' &&
    (isVoiceMode ? message.trim().length > 0 : isChatActive && !awaitingUserMessage)
  );

  useEffect(() => {
    if (!ENABLE_QUEUE_BUTTON_DEBUG_LOGS) {
      return;
    }
    if (!isVoiceMode && message.trim().length === 0) {
      return;
    }
    console.log(
      `[QueueButtonDebug][ChatDialog] gate ${JSON.stringify({
        sessionId: sessionIdForStreams ?? currentSession?.id ?? sessionId ?? null,
        voiceSessionId: voiceStoreSessionId,
        isVoiceMode,
        isChatActive,
        loading,
        awaitingUserMessage,
        pendingApprovalStatus: (visiblePendingApproval ?? effectivePendingApproval)?.status ?? null,
        messageLength: message.trim().length,
        showQueuePendingButton,
      })}`
    );
  }, [
    awaitingUserMessage,
    currentSession?.id,
    effectivePendingApproval?.status,
    visiblePendingApproval?.status,
    isChatActive,
    isVoiceMode,
    loading,
    message,
    sessionId,
    sessionIdForStreams,
    showQueuePendingButton,
    voiceStoreSessionId,
  ]);

  // Log sidebar visibility changes
  useEffect(() => {
    if (!ENABLE_SESSION_DEBUG_LOGS) {
      return;
    }
    sessionDebugLog(() => [
      '[ChatDialog] Stream dock visibility changed:',
      {
        sessionId: activeSessionId,
        totalStreams: orderedStreams.length,
        visibleStreams: visibleStreams.length,
        dockStreamsAvailable,
        streams: orderedStreams.map(s => ({
          streamId: s.streamId,
          appId: s.appId,
          status: s.status,
        })),
      },
    ]);
  }, [
    activeSessionId,
    orderedStreams.length,
    visibleStreams.length,
    dockStreamsAvailable,
    orderedStreams,
  ]);

  const sendDisabled =
    !canSend &&
    !((visiblePendingApproval ?? effectivePendingApproval) && message.trim().length > 0);

  const providerQuotaNotice = providerQuotaDialog
    ? {
        label:
          providerQuotaDialog.kind === 'account'
            ? t('chat.providerQuotaNotice.accountVerificationRequired')
            : t('chat.providerQuotaNotice.quotaReached'),
        onClick: openProviderQuotaDialog,
      }
    : null;

  // Get the active stream entry from the liveStreamStore for expanded view
  const onExamplePhraseSelect = useCallback(
    (phrase: string) => {
      handleExamplePhraseClick(phrase);
    },
    [handleExamplePhraseClick]
  );

  const buildLucasIssueReportPrompt = useCallback(() => {
    const sourceSessionId = currentSession?.id ?? sessionIdForStreams ?? sessionId ?? 'unknown';
    const sourceAgentName = resolvedAgentName || agent?.name || agentId;
    return [
      'Please triage and fix a custom tool/agent issue I just hit.',
      '',
      'Issue context:',
      `- Source agent: ${sourceAgentName}`,
      `- Source agentId: ${agentId}`,
      `- Source sessionId: ${sourceSessionId}`,
      '',
      'Action requested:',
      '- Ask me focused follow-up questions to reproduce.',
      '- Identify likely root cause and impacted tool/agent code.',
      '- Propose and implement a concrete fix plan.',
    ].join('\n');
  }, [agent?.name, agentId, currentSession?.id, resolvedAgentName, sessionId, sessionIdForStreams]);

  const handleReportIssue = useCallback(async () => {
    const lucasAgentId = ROOT_AGENT_ID;
    const reportPrompt = buildLucasIssueReportPrompt();

    try {
      const initResult = await chatAPI.initSession({
        agentId: lucasAgentId,
        userInitiated: true,
        focus: false,
      });
      const lucasSessionId =
        getChatLaunchSessionId(initResult) ?? (await resolveLatestChatSessionId(lucasAgentId));
      if (!lucasSessionId) {
        throw new Error(getChatLaunchError(initResult, 'Failed to initialize Lucas chat'));
      }

      const electronAPI = (
        window as unknown as {
          electronAPI?: {
            avatarMode?: {
              enable?: (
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

      if (electronAPI?.avatarMode?.enable) {
        const overlayResult = await electronAPI.avatarMode.enable(
          lucasAgentId,
          lucasSessionId,
          'text',
          {
            agentName: 'Lucas',
            skipMinimize: true,
            skipIntroPhrase: true,
            summonMessage: reportPrompt,
          }
        );
        if (overlayResult?.success) {
          setCurrentView('chat');
          return;
        }
      }

      const sendResult = await chatAPI.sendMessage(reportPrompt, lucasAgentId, lucasSessionId);
      if (!sendResult?.success) {
        throw new Error(sendResult?.error || 'Failed to send issue report to Lucas');
      }

      setCurrentView('chat');
      showInfo('Started a Lucas issue-report chat.', 5000);
    } catch (error) {
      console.error('[ChatDialog] Failed to start Lucas issue-report chat:', error);
      showError('Failed to start a Lucas issue-report chat.');
    }
  }, [buildLucasIssueReportPrompt, setCurrentView, showError, showInfo]);

  const handleAgentClick = useCallback(() => {
    setCurrentView('agents');
    if (agent?.id) {
      window.dispatchEvent(
        new CustomEvent('chat-dialog:navigate-agent', { detail: { agentId: agent.id } })
      );
    }
  }, [agent?.id]); // setCurrentView is stable from Zustand and doesn't need to be in deps

  // Floating stream dock disabled - using collapsed previews instead

  const mainPanelMaxHeightClass = useUniversalWindowedSizing
    ? 'max-h-full'
    : 'max-h-[calc(100vh-96px)]';
  const chromeClasses = useCardChrome
    ? 'border border-slate-700/60 bg-slate-950/90 shadow-[0_35px_120px_rgba(14,84,143,0.45)]'
    : '';
  const overlayChromeClass = useOverlayChrome ? 'chat-dialog-overlay' : '';
  const mainPanelClasses = [
    'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
    chromeClasses,
    overlayChromeClass,
    mainPanelMaxHeightClass,
    isWaveActive ? 'chat-dialog-wave' : '',
    containerClassName || '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();
  const normalizeModelValue = useCallback((value?: string | null) => {
    if (typeof value !== 'string') {
      return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return undefined;
    }
    const normalized = trimmed.toLowerCase();
    if (normalized === 'not recorded' || normalized === 'unknown') {
      return undefined;
    }
    return trimmed;
  }, []);
  const sessionProviderSettings = useMemo<ProviderModelSettings>(() => {
    const providerSettings = currentSession?.sessionContext?.providerSettings;
    const hasChatProvider = providerSettings && 'chatProvider' in providerSettings;
    const hasChatModel = providerSettings && 'chatModel' in providerSettings;
    const hasVisionProvider = providerSettings && 'visionProvider' in providerSettings;
    const hasVisionModel = providerSettings && 'visionModel' in providerSettings;

    return {
      chatProvider: hasChatProvider
        ? (providerSettings?.chatProvider ?? undefined)
        : (sessionConfigSummary.providerRaw ?? undefined),
      chatModel: hasChatModel
        ? (providerSettings?.chatModel ?? undefined)
        : normalizeModelValue(sessionConfigSummary.model),
      visionProvider: hasVisionProvider
        ? (providerSettings?.visionProvider ?? undefined)
        : (sessionConfigSummary.visionProviderRaw ?? undefined),
      visionModel: hasVisionModel
        ? (providerSettings?.visionModel ?? undefined)
        : normalizeModelValue(sessionConfigSummary.visionModel),
    };
  }, [
    currentSession?.sessionContext?.providerSettings,
    normalizeModelValue,
    sessionConfigSummary.model,
    sessionConfigSummary.providerRaw,
    sessionConfigSummary.visionModel,
    sessionConfigSummary.visionProviderRaw,
  ]);
  const canUseSessionActions = Boolean(effectiveSessionId && allowSessionActions);
  const handleProviderSettingsChange = useCallback(
    async (nextSettings: ProviderModelSettings) => {
      if (!effectiveSessionId) {
        throw new Error('Session must exist before updating provider settings.');
      }
      if (sessionIsActive) {
        throw new Error('Stop the session before changing providers.');
      }
      const normalizedAgentId = currentSession?.agentId ?? agentId;
      if (!normalizedAgentId) {
        throw new Error('Agent ID is required to update provider settings.');
      }
      const cleanedSettings: ProviderModelSettings = {
        chatProvider: nextSettings.chatProvider ?? undefined,
        chatModel: normalizeModelValue(nextSettings.chatModel) ?? undefined,
        visionProvider: nextSettings.visionProvider ?? undefined,
        visionModel: normalizeModelValue(nextSettings.visionModel) ?? undefined,
      };
      const previousSettings: ProviderModelSettings = {
        chatProvider: sessionProviderSettings.chatProvider ?? undefined,
        chatModel: normalizeModelValue(sessionProviderSettings.chatModel) ?? undefined,
        visionProvider: sessionProviderSettings.visionProvider ?? undefined,
        visionModel: normalizeModelValue(sessionProviderSettings.visionModel) ?? undefined,
      };
      const setProviderSettingsArgs: SetProviderSettingsInput = {
        action: 'set_provider_settings',
        sessionId: effectiveSessionId,
        agentId: normalizedAgentId,
        providerSettings: cleanedSettings,
      };
      const result = await executeTool({
        toolName: 'p1_chat',
        args: setProviderSettingsArgs,
        agentId: 'root-agent',
        x_aglit_ai_tool_reason: 'UI: Update session providers',
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to update provider settings.');
      }

      const storeSnapshot = useSessionConversationStore.getState().conversations;
      const baseConversation = storeSnapshot[effectiveSessionId] ?? currentSession;
      if (!baseConversation) {
        return;
      }
      updateConversation(effectiveSessionId, {
        ...baseConversation,
        sessionContext: {
          ...baseConversation.sessionContext,
          providerSettings: cleanedSettings,
        },
      });

      const changed =
        previousSettings.chatProvider !== cleanedSettings.chatProvider ||
        previousSettings.chatModel !== cleanedSettings.chatModel ||
        previousSettings.visionProvider !== cleanedSettings.visionProvider ||
        previousSettings.visionModel !== cleanedSettings.visionModel;

      if (changed) {
        analyticsService.trackEvent('session_provider_settings_changed', {
          agent_id: normalizedAgentId,
          session_id: effectiveSessionId,
          previous_chat_provider: previousSettings.chatProvider ?? undefined,
          previous_chat_model: previousSettings.chatModel ?? undefined,
          previous_vision_provider: previousSettings.visionProvider ?? undefined,
          previous_vision_model: previousSettings.visionModel ?? undefined,
          chat_provider: cleanedSettings.chatProvider ?? undefined,
          chat_model: cleanedSettings.chatModel ?? undefined,
          vision_provider: cleanedSettings.visionProvider ?? undefined,
          vision_model: cleanedSettings.visionModel ?? undefined,
        });
      }
    },
    [
      agentId,
      currentSession,
      effectiveSessionId,
      normalizeModelValue,
      sessionProviderSettings,
      resolveFirstUnauthedProvider,
      restartWithMessage,
      sessionIsActive,
      setProviderAuthDialog,
      updateConversation,
    ]
  );

  const voiceControls = useMemo(
    () => ({
      isVoiceMode,
      isMicMuted,
      recordingState,
      micAudioLevel,
      isWakeWordListening,
      isApprovalListening,
      selectedAudioDeviceId,
      onSelectDevice: handleAudioDeviceSelect,
      onToggleMic: handleHeaderMicToggle,
      ttsVolume,
      onTtsVolumeChange: handleTtsVolumeChange,
      selectedAudioOutputDeviceId,
      onSelectAudioOutputDevice: handleAudioOutputDeviceSelect,
    }),
    [
      handleAudioDeviceSelect,
      handleAudioOutputDeviceSelect,
      handleHeaderMicToggle,
      handleTtsVolumeChange,
      isApprovalListening,
      isMicMuted,
      isVoiceMode,
      isWakeWordListening,
      micAudioLevel,
      recordingState,
      selectedAudioDeviceId,
      selectedAudioOutputDeviceId,
      ttsVolume,
    ]
  );
  const handleAgentViewUserActionsChange = useCallback(
    (value: boolean) => {
      setShareUserActionsWithAgent(value);
      trackChatInteraction('chat_read_only_mode_changed', {
        allow_agent_view_user_actions: value ? 1 : 0,
        read_only_enabled: value ? 0 : 1,
      });
    },
    [trackChatInteraction]
  );
  const handleShowHiddenMessagesChange = useCallback(
    (value: boolean) => {
      setShowHiddenMessages(value);
      trackChatInteraction('chat_hidden_messages_visibility_changed', {
        show_hidden_messages: value ? 1 : 0,
      });
    },
    [trackChatInteraction]
  );
  const settingsHandlers = useMemo(
    () => ({
      onCloseResources: canUseSessionActions ? handleCloseResources : undefined,
      onSaveChatTitle: canRename ? handleSaveChatTitle : undefined,
      onDeleteChat: canUseSessionActions
        ? () => {
            trackChatInteraction('chat_delete_dialog_opened', {
              source: 'settings_dialog',
            });
            setDeleteDialogOpen(true);
          }
        : undefined,
      onToolClick: (toolId: string) => {
        setToolPageToolId(toolId);
        setCurrentView('tools-builtin');
      },
      onAutoApproveChange: (value: boolean) => {
        void handleAutoApproveToggle(value, 'settings_dialog');
      },
      onAgentViewUserActionsChange: handleAgentViewUserActionsChange,
      onShowHiddenMessagesChange: handleShowHiddenMessagesChange,
      sessionProviderSettings,
      onProviderSettingsChange: handleProviderSettingsChange,
      providerSettingsDisabled: sessionIsActive || !canUseSessionActions,
      providerSettingsDisabledReason: sessionIsActive
        ? 'Stop the session before changing providers.'
        : 'Session is not ready for provider updates.',
      voiceControls,
      analyticsContext: {
        chatSurface: analyticsSurface,
        chatMode: analyticsChatMode,
        sessionId: analyticsSessionId,
        agentId: analyticsAgentId,
      },
    }),
    [
      analyticsAgentId,
      analyticsSessionId,
      analyticsSurface,
      canUseSessionActions,
      canRename,
      handleCloseResources,
      handleSaveChatTitle,
      handleAutoApproveToggle,
      handleAgentViewUserActionsChange,
      handleShowHiddenMessagesChange,
      setCurrentView,
      setToolPageToolId,
      setDeleteDialogOpen,
      trackChatInteraction,
      analyticsChatMode,
      sessionIsActive,
      sessionProviderSettings,
      handleProviderSettingsChange,
      voiceControls,
    ]
  );

  const streamPreviewContainerRef = useRef<HTMLDivElement | null>(null);
  const streamPreviewDragRef = useRef({
    active: false,
    startX: 0,
    scrollLeft: 0,
    dragged: false,
    holdActivated: false,
    holdTimeoutId: null as ReturnType<typeof setTimeout> | null,
    pointerId: null as number | null,
  });

  const handleStreamPreviewPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      const container = streamPreviewContainerRef.current;
      if (!container) return;
      streamPreviewDragRef.current = {
        active: true,
        startX: event.clientX,
        scrollLeft: container.scrollLeft,
        dragged: false,
        holdActivated: false,
        holdTimeoutId: null,
        pointerId: event.pointerId,
      };
      const holdTimeoutId = setTimeout(() => {
        const state = streamPreviewDragRef.current;
        if (!state.active) {
          return;
        }
        state.holdActivated = true;
        const currentContainer = streamPreviewContainerRef.current;
        if (currentContainer && state.pointerId != null) {
          currentContainer.setPointerCapture(state.pointerId);
        }
      }, 180);
      streamPreviewDragRef.current.holdTimeoutId = holdTimeoutId;
    },
    []
  );

  const handleStreamPreviewPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const state = streamPreviewDragRef.current;
      if (!state.active || !state.holdActivated) return;
      const container = streamPreviewContainerRef.current;
      if (!container) return;
      const delta = event.clientX - state.startX;
      if (!state.dragged && Math.abs(delta) > 6) {
        state.dragged = true;
      }
      if (!state.dragged) {
        return;
      }
      container.scrollLeft = state.scrollLeft - delta;
    },
    []
  );

  const handleStreamPreviewPointerUp = useCallback(() => {
    const container = streamPreviewContainerRef.current;
    const state = streamPreviewDragRef.current;
    if (state.holdTimeoutId) {
      clearTimeout(state.holdTimeoutId);
      state.holdTimeoutId = null;
    }
    if (container) {
      if (state.holdActivated && state.pointerId != null) {
        container.releasePointerCapture(state.pointerId);
      }
    }
    state.active = false;
    state.holdActivated = false;
    state.pointerId = null;
  }, []);

  const handleStreamPreviewClickCapture = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (streamPreviewDragRef.current.dragged) {
      event.preventDefault();
      event.stopPropagation();
      streamPreviewDragRef.current.dragged = false;
    }
  }, []);

  const handleStreamPreviewWheel = useCallback((event: React.WheelEvent<HTMLDivElement>) => {
    const container = streamPreviewContainerRef.current;
    if (!container) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    container.scrollLeft += event.deltaY;
    event.preventDefault();
  }, []);

  const handleWindowedHeaderPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!windowed || event.button !== 0 || event.defaultPrevented) {
        return;
      }

      const target = event.target as HTMLElement | null;
      if (
        target?.closest(
          '[data-window-drag-ignore="true"], button, a, input, textarea, select, summary, [role="button"], [role="switch"]'
        )
      ) {
        return;
      }

      const overlayApi = (
        window as {
          avatarOverlayAPI?: {
            beginWindowDrag?: (screenX: number, screenY: number) => Promise<{ success: boolean }>;
            updateWindowDrag?: (screenX: number, screenY: number) => Promise<{ success: boolean }>;
            endWindowDrag?: () => Promise<{ success: boolean }>;
          };
        }
      ).avatarOverlayAPI;

      if (
        !overlayApi?.beginWindowDrag ||
        !overlayApi?.updateWindowDrag ||
        !overlayApi?.endWindowDrag
      ) {
        return;
      }

      void overlayApi.beginWindowDrag(event.screenX, event.screenY);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        void overlayApi.updateWindowDrag?.(moveEvent.screenX, moveEvent.screenY);
      };

      const finishDrag = () => {
        window.removeEventListener('pointermove', handlePointerMove, true);
        window.removeEventListener('pointerup', finishDrag, true);
        window.removeEventListener('pointercancel', finishDrag, true);
        void overlayApi.endWindowDrag?.();
      };

      window.addEventListener('pointermove', handlePointerMove, true);
      window.addEventListener('pointerup', finishDrag, true);
      window.addEventListener('pointercancel', finishDrag, true);
    },
    [windowed]
  );

  const publicSelectedVisualStream = useMemo(() => {
    const localSessionId = sessionIdForStreams ?? sessionForTimeline.id ?? null;
    const findVisualStreamById = (streamId: string): LiveStream | null => {
      const match = orderedStreams.find(stream => {
        if (stream.streamId !== streamId) {
          return false;
        }
        if (localSessionId && stream.sessionId && stream.sessionId !== localSessionId) {
          return false;
        }
        return true;
      });
      if (!match || isTerminalStream(match) || isFileStream(match)) {
        return null;
      }
      return getVisualFrames(match).length > 0 ? match : null;
    };

    if (activeStreamId) {
      const activeVisualStream = findVisualStreamById(activeStreamId);
      if (activeVisualStream) {
        return activeVisualStream;
      }
    }

    if (desktopStream && getVisualFrames(desktopStream).length > 0) {
      return desktopStream;
    }

    return visualStreams[0] ?? null;
  }, [
    activeStreamId,
    desktopStream,
    orderedStreams,
    sessionForTimeline.id,
    sessionIdForStreams,
    visualStreams,
  ]);

  const chatPaneContent = (
    <>
      <div className="relative flex flex-1 min-h-0 flex-col">
        {/* Collapsed stream previews - voice mode: float on top right; chat mode: push content down */}
        {orderedStreams.length > 0 ? (
          <div
            className={
              isVoiceMode
                ? 'absolute top-2 right-2 z-20 left-2 pointer-events-auto'
                : isPublicLayout || windowed
                  ? 'flex justify-start px-3 pt-3 pb-2'
                  : 'flex justify-start pl-2 pr-2 pt-2 pb-2'
            }
          >
            <div className="flex items-center gap-2 min-w-0">
              <div
                ref={streamPreviewContainerRef}
                className="flex flex-nowrap gap-1.5 overflow-x-auto scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent cursor-grab active:cursor-grabbing"
                onPointerDown={handleStreamPreviewPointerDown}
                onPointerMove={handleStreamPreviewPointerMove}
                onPointerUp={handleStreamPreviewPointerUp}
                onPointerLeave={handleStreamPreviewPointerUp}
                onClickCapture={handleStreamPreviewClickCapture}
                onWheel={handleStreamPreviewWheel}
              >
                {orderedStreams.map(stream => {
                  const previewSessionId = stream.sessionId ?? sessionIdForStreams ?? null;
                  if (!previewSessionId) return null;
                  return (
                    <CollapsedStreamPreview
                      key={`${previewSessionId}:${stream.streamId}`}
                      sessionId={previewSessionId}
                      streamId={stream.streamId}
                      emphasized={useUniversalWindowedSizing}
                      onExpand={() => {
                        const electronAPI = (
                          window as {
                            electronAPI?: {
                              avatarMode?: {
                                enable: (
                                  agent: string,
                                  session: string | null,
                                  mode: 'text' | 'voice',
                                  options?: { skipMinimize?: boolean }
                                ) => Promise<{ success: boolean }>;
                              };
                            };
                          }
                        ).electronAPI;
                        if (windowed) {
                          openLiveStreamWithTracking(
                            previewSessionId,
                            stream.streamId,
                            'collapsed_preview'
                          );
                          return;
                        }
                        if (electronAPI?.avatarMode?.enable) {
                          electronAPI.avatarMode
                            .enable(agentId, previewSessionId, mode, {
                              skipMinimize: true,
                            })
                            .catch(() => {
                              openLiveStreamWithTracking(
                                previewSessionId,
                                stream.streamId,
                                'collapsed_preview'
                              );
                            });
                        } else {
                          openLiveStreamWithTracking(
                            previewSessionId,
                            stream.streamId,
                            'collapsed_preview'
                          );
                        }
                      }}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}

        <div
          className={`flex flex-1 min-h-0 min-w-0 flex-col ${
            useUniversalWindowedSizing ? 'px-1 pt-1 pb-1' : 'px-1 pt-3 pb-3 sm:px-3 sm:pb-3'
          }`}
        >
          <div
            className={`flex flex-1 min-h-0 flex-col ${
              useUniversalWindowedSizing ? 'gap-0' : 'gap-3'
            }`}
          >
            {isVoiceMode ? (
              <>
                <div
                  className={`flex ${windowed || isPublicLayout ? 'flex-1' : 'flex-none'} w-full ${windowed || isPublicLayout ? '' : 'min-h-[320px] max-h-[420px]'}`}
                >
                  <VoiceChatContainer
                    sessionId={sessionIdForStreams}
                    agentId={agentId}
                    agentConfigOverride={agent}
                    skipIntroPhrase={
                      skipIntroPhrase ||
                      skipIntroFromPrewarm ||
                      summonedViaWakeWord ||
                      Boolean(summonMessage) ||
                      awaitingUserMessage ||
                      skipIntroOnToggleRef.current
                    }
                  />
                </div>
                {!windowed && !isPublicLayout ? (
                  <div
                    ref={timelineContainerRef}
                    className="flex flex-1 min-h-0 w-full overflow-hidden"
                  >
                    <TextChatTimeline
                      sessionId={sessionIdForStreams ?? sessionForTimeline.id}
                      agentId={agentId}
                      showHiddenMessages={showHiddenMessages}
                      userMessageSentCounter={userMessageSentCounter}
                      onExamplePhraseSelect={onExamplePhraseSelect}
                      showExampleChipsInEmptyState={exampleChipsVisible}
                      exampleCarouselVariant={exampleCarouselVariant}
                      isDialogOpen={isOpen}
                      isSessionHydrating={hydratingSession}
                      hidePrewarmGreeting={hidePrewarmGreeting}
                      onOpenApprovalDialog={
                        visiblePendingApproval?.status === 'pending'
                          ? handleAvatarViewApprovalDetails
                          : undefined
                      }
                      compactSizing={useUniversalWindowedSizing}
                      analyticsContext={{
                        chatSurface: analyticsSurface,
                        chatMode: analyticsChatMode,
                        sessionId: analyticsSessionId,
                        agentId: analyticsAgentId,
                      }}
                    />
                  </div>
                ) : null}
              </>
            ) : (
              <div
                ref={timelineContainerRef}
                className="flex flex-1 min-h-0 w-full overflow-hidden"
              >
                <TextChatTimeline
                  // Primary identifiers - component fetches data from stores
                  sessionId={sessionIdForStreams ?? sessionForTimeline.id}
                  agentId={agentId}
                  showHiddenMessages={showHiddenMessages}
                  userMessageSentCounter={userMessageSentCounter}
                  // Optional callbacks and dialog state
                  onExamplePhraseSelect={onExamplePhraseSelect}
                  showExampleChipsInEmptyState={exampleChipsVisible}
                  exampleCarouselVariant={exampleCarouselVariant}
                  isDialogOpen={isOpen}
                  isSessionHydrating={hydratingSession}
                  hidePrewarmGreeting={hidePrewarmGreeting}
                  onOpenApprovalDialog={
                    visiblePendingApproval?.status === 'pending'
                      ? handleAvatarViewApprovalDetails
                      : undefined
                  }
                  compactSizing={useUniversalWindowedSizing}
                  analyticsContext={{
                    chatSurface: analyticsSurface,
                    chatMode: analyticsChatMode,
                    sessionId: analyticsSessionId,
                    agentId: analyticsAgentId,
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      <footer
        className={`flex-none border-t border-slate-800/60 bg-slate-900/80 pb-[env(safe-area-inset-bottom)] ${
          useUniversalWindowedSizing ? 'px-2 py-2' : 'px-3 sm:px-5 py-3 sm:py-4'
        } ${windowed ? 'chat-chrome-main-gradient rounded-b-[16px]' : ''}`}
      >
        <ChatInputPanel
          sessionId={sessionIdForStreams ?? voiceSessionId}
          showUnsafeWarning={false}
          followUpMessage={message}
          placeholder={placeholder}
          onMessageChange={setMessage}
          onAbort={stopAvailable ? abortStreaming : undefined}
          onSendClick={() => void handleSend()}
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
          isLoadingOverride={loading || hydratingSession || explicitSessionPlaceholderWaiting}
          suggestions={{
            suggestedFollowUps: stopAvailable || isChatActive ? [] : visibleFollowUpSuggestions,
            onSuggestionClick: handleFollowUpSuggestionClick,
          }}
          quotaNotice={providerQuotaNotice ?? undefined}
          todo={{
            onQueueClick: handleQueue,
            onEnqueueClick: handleQueue,
            onQueuePendingMessage: handleQueuePendingMessage,
            queueDisabled,
            queueing,
            queuedMessages,
            queuedPendingCount,
            queueDialogSignal: todoDialogSignal,
            dialogProps: {
              sessionId: sessionIdForStreams,
              onCancelTodo: handleTrackedCancelTodo,
              onMarkTodoDone: handleTrackedMarkTodoDone,
              onAddTodo: handleTrackedAddTodo,
            },
          }}
        />
      </footer>
    </>
  );

  const publicStreamPane = (
    <div className="flex h-full min-h-0 w-full flex-col overflow-hidden">
      {publicSelectedVisualStream ? (
        <LiveStreamWindow
          event={publicSelectedVisualStream}
          attachmentSessionId={attachmentSessionId ?? undefined}
          variant="full"
          showControls={true}
          className="h-full w-full max-h-none rounded-none border-0 shadow-none"
          onOpenStream={openLiveStreamWithTracking}
          availableVisualStreams={visualStreams}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-slate-950 px-6 text-slate-200">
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
                void handleOpenComputer();
              }}
              disabled={startingPublicDesktopStream || !allowSessionActions}
              className="mt-1 rounded-full border border-slate-700/70 bg-slate-900/70 px-4 py-2 text-xs font-semibold text-slate-100 transition hover:bg-slate-800 disabled:opacity-60"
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

  const mainPanel = (
    <div className={`${mainPanelClasses} relative overflow-hidden`}>
      {!hideHeader ? (
        <DesktopChatHeader
          agent={agent}
          agentId={agentId}
          allowSessionActions={allowSessionActions}
          metadataTooltip={metadataTooltip}
          variant={windowed ? 'windowed' : headerVariant}
          onBack={!windowed && isPublicLayout ? (onBack ?? undefined) : undefined}
          chatTitle={sessionTitle}
          chatSubtitle={headerSubtitle}
          onExpand={!windowed && hasElectronOverlay ? handlePopOutToOverlay : undefined}
          onAgentClick={allowAgentNavigation ? handleAgentClick : undefined}
          autopilotEnabled={autoApproveTools}
          onAutopilotToggle={value => {
            void handleAutoApproveToggle(value, 'header');
          }}
          loadPublishAgent={loadPublishAgent}
          docsBaseUrl={!isPublicLayout ? (sessionDocsApiBaseUrl ?? undefined) : undefined}
          sessionId={effectiveSessionId}
          onOpenSettings={handleOpenSettings}
          onReportIssue={handleReportIssue}
          onOpenComputer={isPublicLayout ? handleOpenComputer : undefined}
          computerDisabled={!desktopStream && !allowSessionActions}
          onOpenTerminal={isPublicLayout ? handleOpenTerminal : undefined}
          terminalDisabled={!allowSessionActions}
        />
      ) : null}

      {isPublicLayout && errorBanner ? (
        <div className="px-3 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100 shadow-sm">
            <div className="flex-1 text-left">{errorBanner}</div>
            <button
              type="button"
              onClick={() => clearErrorBanner()}
              className="inline-flex items-center justify-center rounded-full border border-transparent bg-transparent px-2 py-1 text-xs text-amber-100/70 hover:text-amber-50"
              aria-label="Dismiss banner"
            >
              ✕
            </button>
          </div>
        </div>
      ) : null}

      {isPublicLayout ? (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden md:flex-row">
          <section className="flex min-h-0 min-w-0 flex-1 border-b border-slate-800/70 bg-slate-950 md:basis-3/4 md:border-b-0 md:border-r">
            {publicStreamPane}
          </section>
          <aside
            className="flex min-h-0 w-full flex-col overflow-hidden bg-slate-950/95 md:basis-1/4 md:flex-none"
            style={{ minWidth: `${PUBLIC_CHAT_SIDEBAR_MIN_WIDTH_PX}px` }}
          >
            {chatPaneContent}
          </aside>
        </div>
      ) : (
        chatPaneContent
      )}
    </div>
  );

  const dialogContentRef = useRef<HTMLDivElement | null>(null);
  const publicDockPadding = 0;

  const dialogMaxHeightClass = isPublicLayout ? 'max-h-full' : 'max-h-[calc(100vh-64px)]';
  const baseDialogContentClass = `relative flex h-full flex-1 min-h-0 min-w-0 overflow-visible ${dialogMaxHeightClass}`;
  const desktopSidePaddingClass = '';
  const publicSidePaddingClass = '';
  const dialogWidthPaddingClass = isPublicLayout
    ? 'w-full'
    : 'max-w-[1100px] w-full mx-auto px-6 sm:px-8';
  const dialogContentStyle =
    isPublicLayout && publicDockPadding > 0
      ? { paddingRight: `${publicDockPadding}px` }
      : undefined;
  const dialogContentClassName = [
    baseDialogContentClass,
    desktopSidePaddingClass,
    publicSidePaddingClass,
    dialogWidthPaddingClass,
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  const dialogContent = (
    <div ref={dialogContentRef} className={dialogContentClassName} style={dialogContentStyle}>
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
        if (onChatDeleted) {
          onChatDeleted();
        } else {
          resetAndClose();
        }
      }}
      sessionTitle={stripPastedTags(sessionTitle)}
    />
  );

  const pendingApprovalIsExecuteToolsBatch = (() => {
    if (!effectivePendingApproval?.tool) {
      return false;
    }
    const args =
      effectivePendingApproval.tool.arguments &&
      typeof effectivePendingApproval.tool.arguments === 'object'
        ? (effectivePendingApproval.tool.arguments as Record<string, unknown>)
        : null;
    const action = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : '';
    const hasNestedTools = Array.isArray(args?.calls) || Array.isArray(args?.tools);
    const resolvedToolId =
      typeof effectivePendingApproval.tool.presentation?.resolvedToolId === 'string' &&
      effectivePendingApproval.tool.presentation.resolvedToolId.trim().length > 0
        ? effectivePendingApproval.tool.presentation.resolvedToolId.trim()
        : null;
    const normalizedToolId = normalizeToolIdentifier(
      resolvedToolId ?? effectivePendingApproval.tool.name ?? ''
    );
    if (
      normalizedToolId === 'system_execute_tools_internal' ||
      normalizedToolId === 'p1_system_execute_tools'
    ) {
      return action === 'execute_tools' || hasNestedTools;
    }
    if (normalizedToolId === 'p1_system' || normalizedToolId.startsWith('p1_system_')) {
      const suffixAction = normalizedToolId.startsWith('p1_system_')
        ? normalizedToolId.slice('p1_system_'.length)
        : '';
      const effectiveAction = action || suffixAction;
      return (
        effectiveAction === 'execute_tools' || (effectiveAction.length === 0 && hasNestedTools)
      );
    }
    return false;
  })();

  const shouldShowApprovalDialog = Boolean(
    effectivePendingApproval &&
    (effectivePendingApproval.type === 'permission' ||
      pendingApprovalIsExecuteToolsBatch ||
      !autoApproveTools) &&
    dismissedApprovalId !== effectivePendingApprovalId &&
    (!isVoiceMode || showAvatarApprovalDialog) &&
    // Don't show in main app when overlay is active - overlay handles approvals
    !avatarOverlayActive
  );
  const lastTrackedApprovalDialogIdRef = useRef<string | null>(null);
  useEffect(() => {
    const approvalId = effectivePendingApproval?.id ?? null;
    if (!shouldShowApprovalDialog || !approvalId) {
      return;
    }
    if (lastTrackedApprovalDialogIdRef.current === approvalId) {
      return;
    }
    lastTrackedApprovalDialogIdRef.current = approvalId;
    trackChatInteraction('chat_tool_approval_shown', {
      approval_id: approvalId,
      tool_name:
        effectivePendingApproval?.tool?.name ??
        effectivePendingApproval?.tool?.presentation?.resolvedToolId ??
        undefined,
    });
  }, [effectivePendingApproval, shouldShowApprovalDialog, trackChatInteraction]);

  const approvalPreview = useMemo<{
    frameSrc: string | null;
    overlay: { xPercent: number; yPercent: number } | null;
    streamLabel: string | null;
    streamIcon: string | null;
    streamId: string | null;
  } | null>(() => {
    const approvalSource = effectivePendingApproval;
    if (!approvalSource || !shouldShowApprovalDialog) {
      return null;
    }
    const args =
      approvalSource.tool?.arguments && typeof approvalSource.tool.arguments === 'object'
        ? (approvalSource.tool.arguments as Record<string, any>)
        : {};
    const normalizedToolId = normalizeToolIdentifier(
      approvalSource.tool?.presentation?.resolvedToolId ?? approvalSource.tool?.name
    );
    if (!normalizedToolId) {
      return null;
    }
    const targetSessionId = approvalSource.sessionId ?? sessionIdForStreams;
    if (!targetSessionId) {
      return null;
    }

    // Use deriveStreamTargetHints to extract appId, windowId, etc. from tool arguments
    // This matches the logic used in TextChatTimeline for tool preview resolution
    const toolMeta = (approvalSource.tool as Record<string, any> | undefined)?.metadata;
    const hints = deriveStreamTargetHints(args, [
      toolMeta && typeof toolMeta === 'object' ? toolMeta : undefined,
    ]);

    // Try to find stream by explicit streamId first
    const pausedStreamId = toIdentifierString(approvalSource.streamId);
    const streamIdFromArgs =
      typeof (args.streamId ?? args.streamID) === 'string'
        ? ((args.streamId ?? args.streamID) as string)
        : undefined;
    const explicitStreamId = pausedStreamId || streamIdFromArgs || hints.streamId || null;
    const hasUniqueTuple = hasUniqueStreamTargetTuple(hints);

    let stream: LiveStream | null = null;

    // First try explicit streamId lookup
    if (explicitStreamId) {
      const directStream =
        getStreamFromStore(targetSessionId, explicitStreamId) ??
        liveStreams.find(entry => entry.streamId === explicitStreamId) ??
        null;
      stream =
        directStream && (!hasUniqueTuple || streamMatchesTargetTuple(directStream, hints))
          ? directStream
          : null;
    }

    // If no stream found by explicit ID, use findStreamForToolPreview to match by appId/windowId
    if (!stream && liveStreams.length > 0) {
      stream = findStreamForToolPreview(normalizedToolId, liveStreams, hints);
    }

    const frame = stream ? getLatestVisualFrameEntry(stream) : null;
    const trimLabel = (value: unknown): string | null => {
      if (typeof value !== 'string') {
        return null;
      }
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : null;
    };
    const isBrowserTabPreview = Boolean(
      normalizedToolId.startsWith('p1_browser') &&
      (stream?.tabId ||
        stream?.tabName ||
        (toolMeta as Record<string, unknown> | undefined)?.tabId ||
        (toolMeta as Record<string, unknown> | undefined)?.targetTabId ||
        (toolMeta as Record<string, unknown> | undefined)?.tabName)
    );
    const websiteLabel =
      trimLabel((toolMeta as Record<string, unknown> | undefined)?.displayName) ??
      trimLabel((toolMeta as Record<string, unknown> | undefined)?.website);
    const tabTitle =
      trimLabel(stream?.tabName) ??
      trimLabel((toolMeta as Record<string, unknown> | undefined)?.tabName) ??
      trimLabel(stream?.windowName) ??
      trimLabel(approvalSource.windowName);
    const fallbackStreamLabel =
      approvalSource.appName || approvalSource.windowName
        ? deriveStreamTitle(approvalSource.appName ?? '', approvalSource.windowName ?? '')
        : null;
    const streamLabel =
      stream && frame
        ? isBrowserTabPreview
          ? (() => {
              const primary =
                websiteLabel && websiteLabel.toLowerCase() !== 'browser'
                  ? websiteLabel
                  : (trimLabel(stream.appName) ?? 'Browser');
              if (tabTitle && tabTitle.toLowerCase() !== primary.toLowerCase()) {
                return `${primary}\n${tabTitle}`;
              }
              return primary;
            })()
          : getStreamTitle(stream)
        : frame
          ? fallbackStreamLabel
          : null;
    const streamIcon =
      (isBrowserTabPreview
        ? trimLabel((toolMeta as Record<string, unknown> | undefined)?.appIcon)
        : null) ??
      stream?.appIcon ??
      approvalSource.appIcon ??
      null;
    const resolvedStreamId = stream?.streamId ?? explicitStreamId ?? null;
    if (!stream || !frame) {
      return {
        frameSrc: null,
        overlay: null,
        streamLabel,
        streamIcon,
        streamId: resolvedStreamId,
      };
    }
    const frameSrc = resolveSessionAssetSrc([frame.path]) ?? frame.path;
    const overlay = isClickToolIdentifier(normalizedToolId)
      ? (computeClickOverlay(args, frame) ?? deriveOverlayFromAnnotations(stream, frame))
      : null;
    return {
      frameSrc,
      overlay,
      streamLabel,
      streamIcon,
      streamId: resolvedStreamId,
    };
  }, [
    effectivePendingApproval,
    getStreamFromStore,
    liveStreams,
    sessionIdForStreams,
    shouldShowApprovalDialog,
  ]);

  const approvalRequestText = resolvePendingApprovalRequest(effectivePendingApproval);

  const handleCloseApprovalDialog = useCallback(() => {
    if (effectivePendingApproval) {
      trackChatInteraction('chat_tool_approval_dismissed', {
        approval_id: effectivePendingApproval.id,
        tool_name:
          effectivePendingApproval.tool?.name ??
          effectivePendingApproval.tool?.presentation?.resolvedToolId ??
          undefined,
      });
    }
    dismissApproval();
    clearStickyApproval();
    setShowAvatarApprovalDialog(false);
  }, [
    clearStickyApproval,
    dismissApproval,
    effectivePendingApproval,
    setShowAvatarApprovalDialog,
    trackChatInteraction,
  ]);

  // Build mock execution for approval dialog
  const approvalMockExecution = useMemo<ToolExecutionRecord | null>(() => {
    if (!effectivePendingApproval) return null;
    const pendingTool = effectivePendingApproval.tool;
    const pendingArguments =
      pendingTool && pendingTool.arguments && typeof pendingTool.arguments === 'object'
        ? (pendingTool.arguments as Record<string, any>)
        : null;
    if (!pendingArguments) return null;
    const toolId = pendingTool?.presentation?.resolvedToolId ?? pendingTool?.name ?? 'pending_tool';
    const schema = typeof toolId === 'string' ? getToolSchema(toolId) : null;
    const schemaDisplayName =
      schema?.displayName && typeof schema.displayName === 'string'
        ? schema.displayName.trim()
        : null;
    const pendingMetadata =
      pendingTool?.metadata && typeof pendingTool.metadata === 'object'
        ? (pendingTool.metadata as Record<string, unknown>)
        : null;
    const pendingSessionId =
      typeof effectivePendingApproval.sessionId === 'string' &&
      effectivePendingApproval.sessionId.trim().length > 0
        ? effectivePendingApproval.sessionId.trim()
        : typeof pendingMetadata?.sessionId === 'string' &&
            pendingMetadata.sessionId.trim().length > 0
          ? pendingMetadata.sessionId.trim()
          : null;
    const toolName = toolId;
    const presentation =
      pendingTool?.presentation ??
      createToolPresentation({
        toolName,
        resolvedToolId: pendingTool?.presentation?.resolvedToolId ?? pendingTool?.name ?? toolId,
        displayName: schemaDisplayName ?? 'Tool',
        actionLabel:
          typeof pendingMetadata?.actionLabel === 'string'
            ? pendingMetadata.actionLabel
            : undefined,
        appIcon: effectivePendingApproval?.appIcon,
        appId: effectivePendingApproval?.appId,
      });
    return {
      id: effectivePendingApproval.id,
      toolName,
      presentation,
      arguments: pendingArguments,
      result: null,
      isError: false,
      timestamp: effectivePendingApproval.createdAt,
      filePath: '',
      metadata: {
        ...(pendingMetadata ?? {}),
        ...(effectivePendingApproval?.agentId ? { agentId: effectivePendingApproval.agentId } : {}),
        ...(pendingSessionId ? { sessionId: pendingSessionId } : {}),
        resolvedToolId: pendingTool?.presentation?.resolvedToolId ?? pendingTool?.name ?? toolId,
        ...(effectivePendingApproval?.appIcon ? { appIcon: effectivePendingApproval.appIcon } : {}),
        ...(effectivePendingApproval?.appId ? { appId: effectivePendingApproval.appId } : {}),
        ...(effectivePendingApproval?.appName ? { appName: effectivePendingApproval.appName } : {}),
        ...(approvalPreview?.streamLabel
          ? {
              streamLabel: approvalPreview.streamLabel,
              windowName: approvalPreview.streamLabel,
            }
          : {}),
        ...(effectivePendingApproval?.windowName
          ? { windowName: effectivePendingApproval.windowName }
          : {}),
        ...(effectivePendingApproval?.tabName ? { tabName: effectivePendingApproval.tabName } : {}),
      },
    };
  }, [approvalPreview?.streamLabel, effectivePendingApproval]);

  const approvalDialog =
    effectivePendingApproval && shouldShowApprovalDialog && approvalMockExecution ? (
      <ToolDetailDialog
        execution={approvalMockExecution}
        pendingApproval={effectivePendingApproval}
        onClose={handleCloseApprovalDialog}
        approvalRequest={approvalRequestText}
        streamPreview={
          approvalPreview
            ? {
                frameSrc: approvalPreview.frameSrc,
                overlay: approvalPreview.overlay,
                streamLabel: approvalPreview.streamLabel,
                streamIcon: approvalPreview.streamIcon,
                streamId: approvalPreview.streamId,
              }
            : null
        }
        sessionId={sessionIdForStreams}
        onApprove={() => {
          if (effectivePendingApproval) {
            // Capture the approval ID before closing
            const approvalId = effectivePendingApproval.id;
            const approvalData = effectivePendingApproval;
            trackChatInteraction('chat_tool_approved', {
              approval_id: approvalId,
              tool_name:
                approvalData.tool?.name ??
                approvalData.tool?.presentation?.resolvedToolId ??
                undefined,
            });
            // Close dialog immediately to prevent race conditions when new approvals arrive
            handleCloseApprovalDialog();
            const manualActionId =
              approvalData.type === 'manual'
                ? (approvalData.manualActions?.[0]?.id ?? undefined)
                : undefined;
            void handleApproveTool(approvalId, { pendingApproval: approvalData, manualActionId });
          }
        }}
        onReject={() => {
          if (effectivePendingApproval) {
            const approvalData = effectivePendingApproval;
            trackChatInteraction('chat_tool_rejected', {
              approval_id: approvalData.id,
              tool_name:
                approvalData.tool?.name ??
                approvalData.tool?.presentation?.resolvedToolId ??
                undefined,
            });
            handleCloseApprovalDialog();
            void requestToolRejection(approvalData.id, {
              pendingApproval: approvalData,
            });
          }
        }}
        isApproving={approvalLoadingState.isApproving}
        isRejecting={approvalLoadingState.isRejecting}
        resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
      />
    ) : null;

  // Approval reminder removed - now displayed inline in the TextChatTimeline as pending approval banner
  const approvalDialogReminder = null;
  const overlayAutopilotFlareClass = !autoApproveTools ? 'autopilot-attention-flare' : '';
  const overlayAutopilotButtonClass = `cursor-pointer flex items-center gap-2 overflow-hidden rounded-full border px-2.5 py-1.5 text-[8px] font-semibold uppercase tracking-[0.24em] transition disabled:cursor-not-allowed disabled:opacity-50 ${
    autoApproveTools
      ? 'border-cyan-300/45 bg-[linear-gradient(135deg,rgba(34,211,238,0.24),rgba(59,130,246,0.2),rgba(16,185,129,0.16))] text-cyan-50 shadow-[0_0_24px_rgba(34,211,238,0.2),inset_0_1px_0_rgba(255,255,255,0.14)]'
      : 'border-slate-600/70 bg-[linear-gradient(135deg,rgba(15,23,42,0.96),rgba(30,41,59,0.82))] text-slate-300 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] hover:border-cyan-400/35 hover:text-sky-100'
  } ${overlayAutopilotFlareClass}`;
  const overlayAutopilotSignalClass = `h-2 w-2 rounded-full ${
    autoApproveTools ? 'bg-cyan-200 shadow-[0_0_12px_rgba(34,211,238,0.95)]' : 'bg-slate-500'
  }`;

  const handleCloseAssistantReasoning = useCallback(() => {
    setIsAssistantReasoningOpen(false);
    setAssistantReasoningMessages(null);
    setAssistantReasoningTargetKey(null);
    // Clear voice store trigger so it can be triggered again
    if (sessionIdForStreams) {
      setShowReasoningDialog(sessionIdForStreams, false);
    }
  }, [sessionIdForStreams, setShowReasoningDialog]);

  const assistantReasoningDialog =
    isAssistantReasoningOpen && assistantReasoningMessages ? (
      <AssistantReasoningDialog
        isOpen={true}
        onClose={handleCloseAssistantReasoning}
        messages={assistantReasoningMessages}
        fallbackToolExecutions={sessionForTimeline?.toolExecutions ?? []}
        formatTimestamp={formatTimestamp}
        sessionId={sessionIdForStreams}
        onStreamPreviewClick={handleReasoningStreamPreview}
        onToolClick={setReasoningSelectedTool}
        compact={useUniversalWindowedSizing}
        scrollRef={assistantReasoningScrollRef}
        pendingToolApproval={effectivePendingApproval}
        approvingToolId={approvingToolId}
        quotaNotice={providerQuotaNotice ?? undefined}
      />
    ) : null;

  // Tool detail dialog for reasoning dialog tool clicks
  const reasoningToolDialog = reasoningSelectedTool ? (
    <ToolDetailDialog
      execution={reasoningSelectedTool}
      onClose={() => setReasoningSelectedTool(null)}
      sessionId={sessionIdForStreams}
    />
  ) : null;

  const providerDialogs = (
    <>
      {providerQuotaDialog ? (
        <ProviderQuotaDialog
          isOpen={providerQuotaDialogOpen}
          provider={providerQuotaDialog.provider}
          providerLabel={providerQuotaDialog.providerLabel}
          message={providerQuotaDialog.message}
          kind={providerQuotaDialog.kind}
          onClose={dismissProviderQuotaDialog}
          onUpgrade={providerUpgradeUrl ? handleProviderUpgrade : undefined}
          onSwapProviderOrAccount={
            providerQuotaDialog.provider ? handleProviderSwapProviderOrAccount : handleProviderSwitch
          }
        />
      ) : null}
      {providerAuthDialog ? (
        <ProviderReloginDialog
          isOpen={true}
          provider={providerAuthDialog.provider}
          mode={providerAuthDialog.mode}
          onAuthenticated={handleProviderAuthComplete}
          onClose={() => {
            setProviderAuthDialog(null);
            setPendingProviderRetry(null);
          }}
        />
      ) : null}
    </>
  );
  const autopilotConfirmBullets = [
    t('chat.autopilotDialog.bullet1'),
    t('chat.autopilotDialog.bullet2'),
    t('chat.autopilotDialog.bullet3'),
  ].map(bullet => bullet.replace(/^\s*•\s*/u, ''));
  const autopilotConfirmDialog = (
    <ChatAutopilotConfirmDialog
      isOpen={autopilotConfirmOpen}
      closeAriaLabel={t('dialogs.closeDialog')}
      title={t('chat.autopilotDialog.title')}
      description={t('chat.autopilotDialog.description')}
      warning={t('chat.autopilotDialog.warning')}
      bullets={autopilotConfirmBullets}
      confirmLabel={t('chat.autopilotDialog.confirmEnable')}
      cancelLabel={t('common.action.cancel')}
      onResolve={handleAutopilotConfirmClose}
    />
  );

  // Expanded stream dialog - shows when a collapsed preview is clicked
  const activeStream = useMemo(() => {
    if (!activeStreamId) {
      return null;
    }

    const localSessionId = sessionIdForStreams ?? sessionForTimeline.id ?? null;
    const streamFromStore = localSessionId
      ? getStreamFromStore(localSessionId, activeStreamId)
      : null;
    const streamFromList = liveStreams.find(stream => {
      if (stream.streamId !== activeStreamId) {
        return false;
      }
      if (localSessionId && stream.sessionId && stream.sessionId !== localSessionId) {
        return false;
      }
      return true;
    });
    const selectedStream =
      streamFromStore ??
      streamFromList ??
      liveStreams.find(stream => stream.streamId === activeStreamId) ??
      null;
    if (!selectedStream) {
      return null;
    }

    if (isTerminalStream(selectedStream) || isFileStream(selectedStream)) {
      return selectedStream;
    }
    if (getVisualFrames(selectedStream).length > 0) {
      return selectedStream;
    }

    const visualCandidates = orderedStreams.filter(stream => {
      if (isTerminalStream(stream) || isFileStream(stream)) {
        return false;
      }
      if (getVisualFrames(stream).length === 0) {
        return false;
      }
      if (localSessionId && stream.sessionId && stream.sessionId !== localSessionId) {
        return false;
      }
      return true;
    });
    if (visualCandidates.length === 0) {
      return selectedStream;
    }

    const tupleHints = deriveStreamTargetHints(undefined, [
      {
        appId: selectedStream.appId,
        windowId: toIdentifierString(selectedStream.windowId),
        tabId: toIdentifierString(selectedStream.tabId),
      },
    ]);
    if (hasUniqueStreamTargetTuple(tupleHints)) {
      const tupleMatch = visualCandidates.find(candidate =>
        streamMatchesTargetTuple(candidate, tupleHints)
      );
      if (tupleMatch) {
        return tupleMatch;
      }
    }

    const selectedAppId = normalizeNonEmptyString(selectedStream.appId)?.toLowerCase();
    if (selectedAppId) {
      const sameAppCandidates = visualCandidates.filter(
        candidate => normalizeNonEmptyString(candidate.appId)?.toLowerCase() === selectedAppId
      );
      if (sameAppCandidates.length > 0) {
        return (
          [...sameAppCandidates].sort(
            (a, b) => resolveStreamEntryRecency(b) - resolveStreamEntryRecency(a)
          )[0] ?? selectedStream
        );
      }
    }

    return (
      [...visualCandidates].sort(
        (a, b) => resolveStreamEntryRecency(b) - resolveStreamEntryRecency(a)
      )[0] ?? selectedStream
    );
  }, [
    activeStreamId,
    getStreamFromStore,
    liveStreams,
    orderedStreams,
    sessionForTimeline.id,
    sessionIdForStreams,
  ]);
  useEffect(() => {
    if (!activeStreamId || !activeStream) {
      return;
    }
    if (activeStream.streamId === activeStreamId) {
      return;
    }
    chatDialogStreamLog('[ChatDialog] Remapping active stream to visual fallback', {
      from: activeStreamId,
      to: activeStream.streamId,
    });
    setActiveStreamId(activeStream.streamId);
  }, [activeStream, activeStreamId, setActiveStreamId]);
  useEffect(() => {
    if (!activeStreamId) {
      return;
    }
    const frameCount = activeStream?.frames?.length ?? 0;
    if (frameCount <= 1 && sessionIdForStreams) {
      forceHydrateLiveStreams(sessionIdForStreams, agentId ?? null);
    }
  }, [
    activeStream?.frames?.length,
    activeStreamId,
    agentId,
    forceHydrateLiveStreams,
    sessionIdForStreams,
  ]);
  const expandedStreamDialog =
    !isPublicLayout && activeStream ? (
      <DesktopMirroringDialog
        isOpen={true}
        isPublicLayout={isPublicLayout}
        activeStream={activeStream}
        visualStreams={visualStreams}
        attachmentSessionId={attachmentSessionId}
        targetSessionId={sessionIdForStreams ?? sessionForTimeline.id ?? sessionId ?? null}
        agentId={agentId ?? null}
        allowSessionActions={allowSessionActions}
        showInfo={showInfo}
        executeTool={executeTool}
        ensureSessionId={ensureSessionForVoice}
        onClose={closeLiveStreamWithTracking}
        onOpenStream={openLiveStreamWithTracking}
        useUniversalWindowedSizing={useUniversalWindowedSizing}
      />
    ) : null;
  const computerStreamDialog = null;
  const terminalStreamDialog =
    terminalDialogOpen && isPublicLayout ? (
      <TerminalMirroringDialog
        isOpen={true}
        isPublicLayout={isPublicLayout}
        targetSessionId={resolveStreamSessionId(
          sessionIdForStreams,
          sessionForTimeline.id,
          sessionId
        )}
        agentId={agentId ?? null}
        allowSessionActions={allowSessionActions}
        showInfo={showInfo}
        executeTool={executeTool}
        ensureSessionId={ensureSessionForVoice}
        onClose={() => setTerminalDialogOpen(false)}
        useUniversalWindowedSizing={useUniversalWindowedSizing}
      />
    ) : null;

  useEffect(() => {
    if (!computerDialogOpen) return;
    const targetSessionId = resolveStreamSessionId(
      sessionIdForStreams,
      sessionForTimeline.id,
      sessionId
    );
    if (!targetSessionId) return;
    let attempts = 0;
    const maxAttempts = 12;
    let intervalId: ReturnType<typeof setInterval> | null = null;
    const tick = () => {
      if (desktopStream?.frames && desktopStream.frames.length > 1) {
        return;
      }
      attempts += 1;
      forceHydrateLiveStreams(targetSessionId, agentId ?? null);
      if (attempts >= maxAttempts) {
        if (intervalId) {
          clearInterval(intervalId);
          intervalId = null;
        }
      }
    };
    tick();
    intervalId = setInterval(tick, 1000);
    return () => {
      if (intervalId) {
        clearInterval(intervalId);
      }
    };
  }, [
    agentId,
    computerDialogOpen,
    desktopStream?.frames,
    forceHydrateLiveStreams,
    sessionForTimeline.id,
    sessionId,
    sessionIdForStreams,
  ]);
  const settingsDialogPortal = (
    <ChatSettingsDialogPortal sessionId={settingsSessionId} {...settingsHandlers} />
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

  if (isPublicLayout) {
    return (
      <RemoteCameraProvider {...remoteCameraProviderProps}>
        <>
          {dialogContent}
          {renameDialog}
          {deleteDialog}
          {approvalDialog}
          {approvalDialogReminder}
          {assistantReasoningDialog}
          {reasoningToolDialog}
          {providerDialogs}
          {autopilotConfirmDialog}
          {settingsDialogPortal}
          {computerStreamDialog}
          {terminalStreamDialog}
          {rejectReasonDialog}
          {expandedStreamDialog}
        </>
      </RemoteCameraProvider>
    );
  }

  // Windowed mode - compact floating window with simplified header
  // Used by the Electron overlay window (chat or speak mode)
  if (windowed) {
    const windowedShellClass = 'relative w-full h-full';
    return (
      <RemoteCameraProvider {...remoteCameraProviderProps}>
        <div className={windowedShellClass} style={{ borderRadius: '16px' }}>
          <div
            className="relative w-full h-full flex flex-col overflow-hidden"
            style={{
              background:
                'linear-gradient(135deg, rgba(15, 23, 42, 0.98) 0%, rgba(30, 41, 59, 0.98) 100%)',
              borderRadius: '16px',
              border: '1px solid rgba(148, 163, 184, 0.2)',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
            }}
          >
            {/* Compact Header / Drag Region */}
            <div
              className="relative flex items-start justify-between px-3 py-2.5 border-b border-slate-700/50 select-none chat-chrome-main-gradient rounded-t-[16px]"
              onPointerDown={handleWindowedHeaderPointerDown}
            >
              <div className="relative z-10 flex items-stretch min-w-0 self-stretch">
                <div className="min-w-0 flex-1 space-y-1 select-none">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs font-medium text-slate-300 truncate">
                      {resolvedAgentName}
                    </span>
                    <button
                      ref={overlayAgentMenuButtonRef}
                      type="button"
                      data-window-drag-ignore="true"
                      onClick={() => setOverlayAgentMenuOpen(open => !open)}
                      className="inline-flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-md border border-slate-700/60 bg-slate-900/60 text-slate-300 transition hover:border-sky-400/40 hover:text-white"
                      title="Open agent menu"
                      aria-label="Open agent menu"
                    >
                      <MoreHorizontal size={12} />
                    </button>
                  </div>
                  <p
                    className="text-[9px] leading-tight text-slate-400 truncate"
                    title={headerSubtitle}
                  >
                    {headerSubtitle}
                  </p>
                </div>
              </div>
              <div
                data-window-drag-ignore="true"
                className="flex items-center gap-2 shrink-0 self-center"
              >
                <button
                  type="button"
                  role="switch"
                  className={overlayAutopilotButtonClass}
                  aria-checked={autoApproveTools}
                  onClick={() => {
                    void handleAutoApproveToggle(!autoApproveTools, 'overlay_header');
                  }}
                  disabled={!allowSessionActions}
                  title={
                    autoApproveTools ? t('chatHeader.autopilotOn') : t('chatHeader.autopilotOff')
                  }
                  aria-label={
                    autoApproveTools ? t('chatHeader.autopilotOn') : t('chatHeader.autopilotOff')
                  }
                >
                  {t('chatHeader.autopilot')}
                  <span className={overlayAutopilotSignalClass} />
                </button>
                {developerModeEnabled ? (
                  <button
                    type="button"
                    onClick={() => {
                      trackChatInteraction('chat_memory_dialog_opened', {
                        source: 'overlay_header',
                      });
                      setIsMemoryDialogOpen(true);
                    }}
                    className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-lg bg-slate-700/50 text-slate-300 transition-colors hover:bg-slate-600/70 hover:text-white"
                    title={t('chatHeader.agentMemory')}
                    aria-label={t('chatHeader.agentMemory')}
                  >
                    <Brain size={12} />
                  </button>
                ) : null}
                {developerModeEnabled && allowSessionActions ? (
                  <button
                    type="button"
                    onClick={handleOpenSettings}
                    className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-lg bg-slate-700/50 text-slate-300 transition-colors hover:bg-slate-600/70 hover:text-white"
                    title={settingsLabel}
                    aria-label={settingsLabel}
                  >
                    <Settings size={12} />
                  </button>
                ) : null}
                <button
                  onClick={() => {
                    trackChatInteraction('chat_window_close_clicked', {
                      source: 'overlay_header',
                    });
                    // Close the overlay window completely
                    const avatarOverlayAPI = (
                      window as unknown as {
                        avatarOverlayAPI?: { exit?: () => void };
                      }
                    ).avatarOverlayAPI;
                    if (avatarOverlayAPI?.exit) {
                      avatarOverlayAPI.exit();
                    } else {
                      resetAndClose();
                    }
                  }}
                  className="inline-flex h-[22px] w-[22px] items-center justify-center rounded-lg bg-slate-700/50 text-slate-400 transition-colors hover:bg-red-500/20 hover:text-red-400"
                  title={t('chat.overlay.closeWindow')}
                  aria-label={t('chat.overlay.closeWindow')}
                >
                  <X size={12} />
                </button>
              </div>
              <AnchoredLauncherMenu
                isOpen={overlayAgentMenuOpen}
                onClose={() => setOverlayAgentMenuOpen(false)}
                anchorRef={overlayAgentMenuButtonRef}
                side="bottom"
                align="end"
                widthClassName="w-[280px]"
              >
                <div className="pb-1">
                  <div className="px-3 py-2">
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-700/70 bg-slate-900/70 px-2.5 py-2">
                      <div className="min-w-0">
                        <div className="truncate text-[10px] font-medium text-slate-200">
                          Approvals
                        </div>
                        <div className="truncate text-[9px] text-slate-500">
                          Auto-approve read actions
                        </div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={readActionsAutoApproved}
                        aria-label="Toggle auto-approve read actions"
                        onClick={handleToggleReadActionApprovals}
                        disabled={autoApproveTools}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition ${
                          readActionsAutoApproved
                            ? 'border-emerald-300/60 bg-emerald-400/30'
                            : 'border-slate-600/80 bg-slate-700/70'
                        } ${autoApproveTools ? 'cursor-not-allowed opacity-45' : ''}`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                            readActionsAutoApproved ? 'translate-x-4' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>
                  </div>
                  <div className="px-1">
                    <LauncherMenuItem
                      icon={<Shield className="h-[11px] w-[11px]" />}
                      label="Permissions"
                      subtitle="Websites, folders, terminal, apps"
                      onClick={() => {
                        setOverlayAgentMenuOpen(false);
                        setOverlayAgentSettingsDialog('security');
                      }}
                    />
                    <LauncherMenuItem
                      icon={<BrainCircuit className="h-[11px] w-[11px]" />}
                      label="Intelligence"
                      subtitle="Memories and instructions"
                      onClick={() => {
                        setOverlayAgentMenuOpen(false);
                        setOverlayAgentSettingsDialog('intelligence');
                      }}
                    />
                    <LauncherMenuItem
                      icon={<Bug className="h-[11px] w-[11px]" />}
                      label="Report Issue"
                      subtitle="Open Lucas with a debugging brief"
                      onClick={() => {
                        setOverlayAgentMenuOpen(false);
                        void handleReportIssue();
                      }}
                    />
                  </div>
                </div>
              </AnchoredLauncherMenu>
            </div>

            {/* Main Content - uses existing mainPanel with hideHeader */}
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">{mainPanel}</div>

            {/* Dialogs */}
            {settingsDialogPortal}
            {renameDialog}
            {deleteDialog}
            {approvalDialog}
            {approvalDialogReminder}
            {assistantReasoningDialog}
            {reasoningToolDialog}
            {providerDialogs}
            {autopilotConfirmDialog}
            {rejectReasonDialog}
            {expandedStreamDialog}
            <AgentMemoryDialog
              isOpen={isMemoryDialogOpen}
              onClose={() => {
                trackChatInteraction('chat_memory_dialog_closed', {
                  source: 'overlay_dialog',
                });
                setIsMemoryDialogOpen(false);
              }}
              agentId={agentId}
              agentName={resolvedAgentName}
            />
            <HomeAgentSettingsDialogs
              agent={overlayAgentForSettingsDialogs}
              activeDialog={overlayAgentSettingsDialog}
              onClose={() => setOverlayAgentSettingsDialog(null)}
            />
          </div>
        </div>
      </RemoteCameraProvider>
    );
  }

  // When avatar overlay is active, hide the main dialog but keep session management running
  // The overlay window handles all UI, this component just manages the session
  return (
    <RemoteCameraProvider {...remoteCameraProviderProps}>
      <>
        {!avatarOverlayActive && !windowed && (
          <Dialog
            isOpen={isOpen}
            onClose={resetAndClose}
            maxWidth="4xl"
            showCloseButton
            headerContent={null}
            zIndex={99999}
            variant="default"
            contentClassName="p-0"
            overlayPaddingClassName="px-12 sm:px-16 py-12"
            className=""
          >
            {mainPanel}
          </Dialog>
        )}

        {renameDialog}
        {deleteDialog}
        {/* Hide approval dialog when overlay is active - overlay handles approvals via VoiceChatContainer */}
        {!avatarOverlayActive && approvalDialog}
        {!avatarOverlayActive && approvalDialogReminder}
        {assistantReasoningDialog}
        {reasoningToolDialog}
        {!avatarOverlayActive && providerDialogs}
        {!avatarOverlayActive && autopilotConfirmDialog}
        {!avatarOverlayActive && rejectReasonDialog}
        {expandedStreamDialog}
      </>
    </RemoteCameraProvider>
  );
});
