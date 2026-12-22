import { isCustomerHostGuestView } from '../api/customer-host-transport';
import { hasPendingNativeUserInput } from '../stores/sessionActivityState';
import { isMobileNativeRuntimeView } from '../api/private-native-runtime';
import { useTypedTranslation } from '../i18n';

import React, { memo } from 'react';

import {
  ConversationSearchResult,
  P1ChatConversationSummary,
  P1ChatSessionContext,
  SessionContext,
  SessionConversation,
  SessionPausedAction,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  AlertTriangle,
  Bot,
  Star,
  Filter,
  FlaskConical,
  GitBranch,
  Globe,
  ListTodo,
  MessageCircle,
  Plug,
  Search,
  Sparkles,
} from 'lucide-react';

import { getRemoteRuntime } from '../config/remote-runtime';
import {
  chatStarChatKey,
  chatStarIdentity,
  findChatStarChoice,
  isChatStarred,
  resolveChatStarRef,
  useChatStars,
} from '../hooks/useChatStars';
import { useActiveSessionsConnectionState } from '../hooks/useConnectionState';
import { useRecentChatFilters } from '../hooks/useRecentChatFilters';
import { RECENT_CONVERSATIONS_PAGE_SIZE, useRecentConversationsScroll } from '../hooks/useRecentConversationsScroll';
import { executeTool } from '../hooks/useToolsAPI';
import { useRemoteBootstrapStore } from '../stores/remoteBootstrapStore';
import { useRemoteRouteStore } from '../stores/remoteRouteStore';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { useSessionConversationStore } from '../stores/sessionConversationStore';
import { useSessionHistoryStore } from '../stores/sessionHistoryStore';
import {
  ActiveSessionEntry,
  deriveSessionActivityState,
  useSessionStreamingStore,
} from '../stores/sessionStreamingStore';
import {
  type MiniChatDescriptor,
  useWebChatDockStore,
  viewedUpdateScopeKey,
} from '../stores/webChatDockStore';
import {
  extractTaskTitleFromMessage,
  isGenericConversationTitle,
  resolveConversationDisplayTitle,
  taskLabelFromConversationTitle,
} from '../utils/conversationDisplayTitle';
import { scheduleForegroundResume } from '../utils/foregroundResume';
import {
  type PersistedTaskPresentationMetadata,
  readPersistedTaskPresentationMetadata,
  readTaskCompletionStatus,
  resolveSessionTaskId,
} from '../utils/persistedTaskTitle';
import { projectCanonicalSessionMetadata } from '../utils/sessionMetadataProjection';
import { ticketLabelFromSession } from '../utils/sessionParticipants';
import { takePendingConversationSearch } from '../utils/conversationSearchHandoff';
import { ChatSearchInput } from './chat/search/ChatSearchInput';
import { ChatSearchResultRow } from './chat/search/ChatSearchResultRow';
import { isTaskBackedSessionId } from '../utils/sessionStreaming';
import { AnchoredMenu } from './AnchoredMenu';
import { EmployeeStreamThumbnail } from './aglit/EmployeeStreamThumbnail';
import type { RemoteHeaderDeviceOption } from './aglit/RemoteDeviceSelector';
import { stripPastedTags } from './chat/PastedContentInput';
import { ActiveChatIndicator } from './chat/multi-chat/ActiveChatIndicator';
import { isDeviceOncall } from './chat/new-chat/AskOncallButton';
import { ChatStarButton } from './chat/shared/ChatStarButton';
import { resolveToolReason } from './chat/utils/toolReason';
import { resolveToolPreviewMetadata } from './chat/utils/toolPreview';
import {
  DEFAULT_RECENT_CHAT_FILTERS,
  type RecentChatFilters,
  type RecentChatScope,
  type RecentChatTaskMetadata,
  matchesRecentChatFilters,
  matchesRecentChatParticipants,
  matchesRecentChatScope,
  matchesRecentChatSearch,
  oneChatPerTask,
  recentChatTaskMetadata,
} from './recentChatFilters';
import { resolveSessionAssetSrc, SecureImage } from './shared/SecureMedia';
import { HorizontalScrollbar } from './shared/HorizontalScrollbar';
import { VirtualList } from './shared/VirtualList';
import { ChatStatusBadge, chatStatusFromLabel } from './shared/ChatStatusBadge';
import { subscribeTaskCompletion, TaskCompletionIndicator } from './tasks/TaskCompletionIndicator';
import { getTaskTodoProgress } from './tasks/taskMetadata';

const isElectronDesktopShell = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as { electronAPI?: unknown }).electronAPI);

/*
// ActivePausedAction type for tool approvals
interface ActivePausedAction {
  id: string;
  type: 'tool';
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  updatedAt?: string;
  employeeId: string;
  sessionId?: string;
  tool: {
    name: string;
    resolvedId?: string | null;
    arguments: Record<string, unknown>;
  };
  message?: string;
}
*/

const isSessionEntryActive = (session?: ActiveSessionEntry) => {
  return deriveSessionActivityState(session).isRunActive;
};

/** Rows carry either the wire paused action (history) or the session store's
 * (live and lifecycle entries); the panel reads only fields both shapes share. */
const rowPausedAction = (action: P1ChatConversationSummary['pausedAction'] | SessionPausedAction | null | undefined) =>
  action as P1ChatConversationSummary['pausedAction'];

const isSummaryActive = (summary: P1ChatConversationSummary): boolean => {
  const context = summary.sessionContext as Record<string, unknown> | undefined;
  return deriveSessionActivityState({
    status:
      summary.status === 'completed'
        ? 'ended'
        : summary.status === 'active' || summary.status === 'paused'
          ? 'active'
          : undefined,
    executionStatus:
      summary.executionStatus ??
      (typeof context?.executionStatus === 'string' ? context.executionStatus : undefined),
    hasPendingApproval: summary.hasPendingApproval === true,
    awaitingUserMessage:
      summary.awaitingUserMessage === true || context?.awaitingUserMessage === true,
  }).isRunActive;
};

const conversationAttentionLabel = (
  summary: P1ChatConversationSummary,
  activeEntry?: ActiveSessionEntry
): string | null => {
  const pausedAction = activeEntry?.pausedAction !== undefined ? activeEntry.pausedAction : summary.pausedAction;
  if (hasPendingNativeUserInput(pausedAction) ||
      (pausedAction?.type === 'manual' && pausedAction.status === 'pending') ||
      (activeEntry?.awaitingUserMessage ?? summary.awaitingUserMessage ?? summary.sessionContext?.awaitingUserMessage === true)) {
    return 'Needs input';
  }
  return ((activeEntry?.hasPendingApproval ?? summary.hasPendingApproval ?? summary.sessionContext?.hasPendingApproval === true) || pausedAction?.status === 'pending') ? 'Approval needed' : null;
};

export type CustomConversationTag =
  | 'agent-test'
  | 'tool-test'
  | 'delegation-child'
  | 'delegation-parent';

export interface RecentConversationContext {
  isActive: boolean;
  isSynthetic: boolean;
  activeEntry?: ActiveSessionEntry;
  source?: 'history' | 'active' | 'custom';
  customTag?: CustomConversationTag;
  metadata?: Record<string, any>;
  disabled?: boolean;
}

interface CustomConversationEntry {
  summary: P1ChatConversationSummary;
  context?: Partial<RecentConversationContext>;
}

/*
interface PendingApprovalRow {
  sessionId: string;
  employeeId: string;
  agentName: string;
  pausedAction: SessionPausedAction;
}
*/

type ConversationChannel = 'remote-mcp' | 'public-chat' | 'task' | 'local';

const normalizeMetadataValue = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.toLowerCase() : undefined;
};

const isPublicChannelValue = (value?: string | null): boolean => {
  if (!value) {
    return false;
  }
  const normalized = value.replace(/[\s_-]+/g, '').toLowerCase();
  return (
    normalized === 'publicchat' || normalized === 'public' || normalized === 'remotepublicchat'
  );
};

const isPageActiveForRecentConversationPolling = (): boolean => {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return true;
  }
  return document.visibilityState === 'visible' && window.document.hasFocus();
};

const resolveConversationChannel = (
  sessionContext?: SessionContext | P1ChatSessionContext | null,
  activeEntry?: ActiveSessionEntry
): ConversationChannel => {
  const contextRecord = sessionContext as Record<string, any> | undefined;
  const provider =
    normalizeMetadataValue(contextRecord?.providerSettings?.chatProvider) ??
    normalizeMetadataValue(activeEntry?.provider);
  const mode = normalizeMetadataValue(contextRecord?.mode);
  const sourceValue = normalizeMetadataValue(contextRecord?.source);
  const channelLabel = normalizeMetadataValue(contextRecord?.channel as string | undefined);

  if (channelLabel === 'task' || mode === 'task_builder' || sourceValue === 'task_builder') {
    return 'task';
  }

  if (provider === 'remote-mcp' || mode === 'remote-mcp') {
    return 'remote-mcp';
  }

  const visibility = normalizeMetadataValue(contextRecord?.visibility);
  const audience = normalizeMetadataValue(contextRecord?.audience);
  const explicitPublicFlag =
    contextRecord?.public === true ||
    contextRecord?.publicChat === true ||
    contextRecord?.isPublic === true ||
    contextRecord?.public_chat === true;
  const matchesPublic =
    isPublicChannelValue(provider) ||
    isPublicChannelValue(mode) ||
    isPublicChannelValue(sourceValue) ||
    isPublicChannelValue(visibility) ||
    isPublicChannelValue(audience) ||
    isPublicChannelValue(channelLabel);

  if (matchesPublic || explicitPublicFlag) {
    return 'public-chat';
  }

  return 'local';
};

export const isTaskLinkedConversation = (
  summary: Pick<P1ChatConversationSummary, 'id' | 'sessionContext'>,
  conversation?: Pick<SessionConversation, 'taskId' | 'sessionContext'> | null
): boolean => {
  if (isTaskBackedSessionId(summary.id)) {
    return true;
  }
  if (
    resolveSessionTaskId({
      taskId: conversation?.taskId,
      sessionContext: conversation?.sessionContext ?? summary.sessionContext,
    })
  ) {
    return true;
  }
  return resolveConversationChannel(summary.sessionContext) === 'task';
};

const collapseDisplayText = (value?: string | null): string =>
  stripPastedTags(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();

const sanitizeTitle = (title?: string | null, fallback?: string): string => {
  const cleaned = collapseDisplayText(title);
  if (cleaned) {
    return cleaned;
  }
  const cleanedFallback = collapseDisplayText(fallback);
  return cleanedFallback || fallback || '';
};

const resolveRowTitle = (summary: P1ChatConversationSummary, fallback?: string): string => {
  const taskId = resolveSessionTaskId({ sessionContext: summary.sessionContext });
  const resolved = projectCanonicalSessionMetadata({
    sessionId: summary.id,
    title: summary.title,
    sessionContext: summary.sessionContext as SessionConversation['sessionContext'],
    taskId,
    fallbackTitle: fallback,
    employeeId: summary.employeeId,
    agentName: summary.agentName,
  });
  const title = collapseDisplayText(resolved.title);
  if (title && !isGenericConversationTitle(title)) {
    return title;
  }
  const cleanedFallback = collapseDisplayText(fallback);
  if (cleanedFallback && !isGenericConversationTitle(cleanedFallback)) {
    return cleanedFallback;
  }
  return '';
};

const toTimestampMs = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value instanceof Date) {
    const parsed = value.getTime();
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

const getConversationLastVisibleMessageActivityMs = (
  conversation?: SessionConversation | null
): number | null => {
  if (
    !conversation ||
    !Array.isArray(conversation.messages) ||
    conversation.messages.length === 0
  ) {
    return null;
  }

  let latest: number | null = null;
  for (const message of conversation.messages) {
    if (message.hidden === true) {
      continue;
    }
    if (message.role !== 'user' && message.role !== 'assistant') {
      continue;
    }
    const timestamp = toTimestampMs(message.timestamp);
    if (timestamp === null) {
      continue;
    }
    if (latest === null || timestamp > latest) {
      latest = timestamp;
    }
  }

  return latest;
};

const getLastMessageActivityMs = (
  summary: P1ChatConversationSummary,
  activeEntry?: ActiveSessionEntry,
  conversation?: SessionConversation | null
): number => {
  const summaryRecord = summary as unknown as Record<string, unknown>;
  const summaryContext =
    summary.sessionContext && typeof summary.sessionContext === 'object'
      ? (summary.sessionContext as Record<string, unknown>)
      : undefined;

  const fromSummary =
    toTimestampMs(summaryRecord.lastMessageActivity) ??
    toTimestampMs(summaryContext?.lastMessageActivity);
  const fromConversation = getConversationLastVisibleMessageActivityMs(conversation);
  // Paginated summaries can lag messages delivered to an open conversation over SSE.
  // Never let that older summary keep a freshly updated preview's timestamp stale.
  if (fromSummary !== null && fromConversation !== null) {
    return Math.max(fromSummary, fromConversation);
  }
  if (fromSummary !== null) {
    return fromSummary;
  }
  if (fromConversation !== null) {
    return fromConversation;
  }

  return (
    toTimestampMs(summary.lastActivity) ??
    toTimestampMs(summaryContext?.lastDialogUpdatedAt) ??
    toTimestampMs(activeEntry?.startedAt) ??
    0
  );
};

const findChatMatchingAttention = (chats: MiniChatDescriptor[], data: unknown) => {
  if (!data || typeof data !== 'object') return undefined;
  const event = data as Record<string, unknown>;
  return chats.find(
    chat =>
      chat.sessionId === event.sessionId &&
      chat.employeeId === event.employeeId &&
      chat.deviceId === event.deviceId
  );
};

const HIGHLIGHT_START = '__AGLIT_HIGHLIGHT_START__';
const HIGHLIGHT_END = '__AGLIT_HIGHLIGHT_END__';

const resolveSelectedConversationIdFromPath = (pathname: string): string | null => {
  const match = pathname.match(/(?:^|\/)chats\/([^/?#]+)/);
  const rawSessionId = match?.[1]?.trim();
  if (!rawSessionId) {
    return null;
  }
  try {
    return decodeURIComponent(rawSessionId);
  } catch {
    return rawSessionId;
  }
};

const getCurrentPathname = (): string => {
  if (typeof window === 'undefined') {
    return '';
  }
  return window.location.pathname;
};

const useCurrentPathname = (): string => {
  const [pathname, setPathname] = React.useState(getCurrentPathname);

  React.useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const updatePathname = () => {
      setPathname(getCurrentPathname());
    };
    window.addEventListener('popstate', updatePathname);
    window.addEventListener('aglit:remote-route-change', updatePathname as EventListener);
    return () => {
      window.removeEventListener('popstate', updatePathname);
      window.removeEventListener('aglit:remote-route-change', updatePathname as EventListener);
    };
  }, []);

  return pathname;
};

const buildSearchSnippetSegments = (
  snippet?: string | null
): Array<{ text: string; highlighted: boolean }> => {
  if (!snippet) {
    return [];
  }
  // Preserve search highlight markers while removing any other HTML that could be embedded
  const withPlaceholders = stripPastedTags(snippet)
    .replace(/<mark>/gi, HIGHLIGHT_START)
    .replace(/<\/mark>/gi, HIGHLIGHT_END);
  const withoutTags = withPlaceholders.replace(/<\/?[^>]+>/g, '');
  const segments: Array<{ text: string; highlighted: boolean }> = [];
  let cursor = 0;

  while (cursor < withoutTags.length) {
    const start = withoutTags.indexOf(HIGHLIGHT_START, cursor);
    if (start === -1) {
      const text = withoutTags.slice(cursor);
      if (text) {
        segments.push({ text, highlighted: false });
      }
      break;
    }

    if (start > cursor) {
      segments.push({ text: withoutTags.slice(cursor, start), highlighted: false });
    }

    const end = withoutTags.indexOf(HIGHLIGHT_END, start + HIGHLIGHT_START.length);
    if (end === -1) {
      const remaining = withoutTags.slice(start + HIGHLIGHT_START.length);
      if (remaining) {
        segments.push({ text: remaining, highlighted: false });
      }
      break;
    }

    const highlightedText = withoutTags.slice(start + HIGHLIGHT_START.length, end);
    if (highlightedText) {
      segments.push({ text: highlightedText, highlighted: true });
    }

    cursor = end + HIGHLIGHT_END.length;
  }

  return segments;
};

const renderChannelIcon = (channel: ConversationChannel, className: string): React.ReactElement => {
  switch (channel) {
    case 'remote-mcp':
      return <Plug size={12} className={className} />;
    case 'public-chat':
      return <Globe size={12} className={className} />;
    case 'task':
      return <ListTodo size={12} className={className} />;
    default:
      return <MessageCircle size={12} className={className} />;
  }
};

const TOOL_EXECUTION_PREVIEW_SCAN_LIMIT = 40;
// const APPROVAL_PAGE_SIZE = 8;
const PREVIEW_IMAGE_EXTENSION_REGEX = /\.(png|jpe?g|webp|gif|bmp|avif|svg)$/i;
const PREVIEW_NON_IMAGE_HINTS = [
  '/terminal-assets/',
  '/terminals/',
  '.ansi',
  '.txt',
  '.log',
  '.json',
  '.md',
  '.html',
  '.pdf',
];

type PreviewFrameMetadata = {
  framePath?: string;
  isRespondToUser: boolean;
  respondToUserProofExecutionId?: string;
};

type RecentConversationPreviewParts = {
  firstMessage?: string;
  latestMessage?: string;
  latestFromAssistant?: boolean;
  latestIsReasoning: boolean;
  fallbackText?: string;
};

const asRecord = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const pickNonEmptyString = (...candidates: unknown[]): string | undefined => {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') {
      continue;
    }
    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return undefined;
};

const isRenderablePreviewFramePath = (value?: string | null): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (/^data:image\//i.test(trimmed)) {
    return true;
  }
  const normalized = trimmed.split('#')[0]?.split('?')[0]?.toLowerCase() ?? trimmed.toLowerCase();
  if (!normalized) {
    return false;
  }
  if (PREVIEW_IMAGE_EXTENSION_REGEX.test(normalized)) {
    return true;
  }
  if (normalized.includes('/session-assets/') && normalized.includes('/host-file')) {
    try {
      const parsed = new URL(trimmed, window.location.origin);
      const hostFilePath = parsed.searchParams.get('path')?.trim();
      if (hostFilePath && PREVIEW_IMAGE_EXTENSION_REGEX.test(hostFilePath.toLowerCase())) {
        return true;
      }
    } catch {
      const hostFileMatch = trimmed.match(/[?&]path=([^&]+)/i);
      const decodedHostFilePath = hostFileMatch?.[1]
        ? decodeURIComponent(hostFileMatch[1]).trim()
        : '';
      if (
        decodedHostFilePath &&
        PREVIEW_IMAGE_EXTENSION_REGEX.test(decodedHostFilePath.toLowerCase())
      ) {
        return true;
      }
    }
  }
  if (PREVIEW_NON_IMAGE_HINTS.some(hint => normalized.includes(hint))) {
    return false;
  }
  return (
    normalized.includes('/live-stream/') &&
    (normalized.includes('/frame') || normalized.includes('/frames/'))
  );
};

const isVisibleToolExecutionRecord = (
  tool: ToolExecutionRecord | null | undefined
): tool is ToolExecutionRecord => {
  if (!tool || typeof tool !== 'object') {
    return false;
  }

  return true;
};

const extractPreviewFramePathFromMeta = (
  metadata?: Record<string, unknown> | null
): string | undefined => {
  if (!metadata) {
    return undefined;
  }
  const afterFrame = asRecord(metadata.afterFrame);
  const latestFrame = asRecord(metadata.latestFrame);
  const frame = asRecord(metadata.frame);
  const visualFrame = asRecord(metadata.visualFrame);
  return pickNonEmptyString(
    afterFrame?.sessionAssetUri,
    afterFrame?.path,
    latestFrame?.sessionAssetUri,
    latestFrame?.path,
    frame?.sessionAssetUri,
    frame?.path,
    visualFrame?.sessionAssetUri,
    visualFrame?.path,
    metadata.latestFrameSessionAssetUri,
    metadata.imageAssetUri,
    metadata.previewImageUrl,
    metadata.latestFramePath,
    metadata.framePath,
    metadata.screenshotPath,
    metadata.thumbnailPath,
    metadata.sessionAssetUri
  );
};

const parseToolExecutionPreviewMetadata = (
  execution: ToolExecutionRecord
): PreviewFrameMetadata => {
  const executionArgs = asRecord(execution.arguments);
  const fullToolData = asRecord(execution.fullToolData);
  const request = asRecord(fullToolData?.request);
  const requestArguments = asRecord(request?.arguments);

  const toolName = pickNonEmptyString(execution.toolName, request?.toolName);
  const action = pickNonEmptyString(executionArgs?.action, requestArguments?.action);
  const hasFinalMessage =
    typeof executionArgs?.finalMessage === 'string' ||
    typeof requestArguments?.finalMessage === 'string';
  const isRespondToUser =
    toolName === 'p1_system' && (action === 'respond_to_user' || hasFinalMessage);

  const result = asRecord(execution.result);
  const resultMeta = asRecord(result?._meta);
  const fullResponse = asRecord(fullToolData?.response);
  const fullResponseMeta = asRecord(fullResponse?._meta);
  const metadata = asRecord(execution.metadata);
  const rawFramePath =
    extractPreviewFramePathFromMeta(resultMeta) ??
    extractPreviewFramePathFromMeta(fullResponseMeta) ??
    extractPreviewFramePathFromMeta(metadata);
  const framePath = isRenderablePreviewFramePath(rawFramePath) ? rawFramePath : undefined;

  const respondToUserProofExecutionId = isRespondToUser
    ? pickNonEmptyString(
        executionArgs?.toolExecutionId,
        executionArgs?.tool_execution_id,
        requestArguments?.toolExecutionId,
        requestArguments?.tool_execution_id
      )
    : undefined;

  return {
    framePath,
    isRespondToUser,
    respondToUserProofExecutionId,
  };
};

const resolvePreviewFramePathFromToolExecutions = (
  toolExecutions?: ToolExecutionRecord[]
): string | undefined => {
  if (!toolExecutions || toolExecutions.length === 0) {
    return undefined;
  }

  let latestRespondFramePath: string | undefined;
  let respondToUserProofExecutionId: string | undefined;
  const framePathByExecutionId = new Map<string, string>();

  for (
    let i = toolExecutions.length - 1, scanned = 0;
    i >= 0 && scanned < TOOL_EXECUTION_PREVIEW_SCAN_LIMIT;
    i -= 1, scanned += 1
  ) {
    const execution = toolExecutions[i];
    if (!isVisibleToolExecutionRecord(execution)) {
      continue;
    }

    const metadata = parseToolExecutionPreviewMetadata(execution);
    if (metadata.framePath) {
      framePathByExecutionId.set(execution.id, metadata.framePath);
    }

    if (!metadata.isRespondToUser) {
      continue;
    }
    if (!latestRespondFramePath && metadata.framePath) {
      latestRespondFramePath = metadata.framePath;
    }
    if (!respondToUserProofExecutionId && metadata.respondToUserProofExecutionId) {
      respondToUserProofExecutionId = metadata.respondToUserProofExecutionId;
    }
    if (latestRespondFramePath && respondToUserProofExecutionId) {
      break;
    }
  }

  if (respondToUserProofExecutionId) {
    const proofFramePath = framePathByExecutionId.get(respondToUserProofExecutionId);
    if (proofFramePath) {
      return proofFramePath;
    }
  }

  // Preserve legacy explicitly attached proof, then fall back to current native captures.
  if (latestRespondFramePath) return latestRespondFramePath;
  // Native final messages no longer call respond_to_user. Keep automatic previews
  // current using the same normalized evidence as the tool timeline.
  for (
    let i = toolExecutions.length - 1, scanned = 0;
    i >= 0 && scanned < TOOL_EXECUTION_PREVIEW_SCAN_LIMIT;
    i -= 1, scanned += 1
  ) {
    const execution = toolExecutions[i];
    if (!isVisibleToolExecutionRecord(execution)) continue;
    const metadata = resolveToolPreviewMetadata(execution);
    const framePath = extractPreviewFramePathFromMeta(metadata);
    if (isRenderablePreviewFramePath(framePath)) return framePath;
  }
  return undefined;
};

const resolveLatestVisibleToolReason = (
  toolExecutions?: ToolExecutionRecord[]
): { text: string; timestamp: number | null } | undefined => {
  if (!toolExecutions || toolExecutions.length === 0) {
    return undefined;
  }

  for (
    let i = toolExecutions.length - 1, scanned = 0;
    i >= 0 && scanned < TOOL_EXECUTION_PREVIEW_SCAN_LIMIT;
    i -= 1, scanned += 1
  ) {
    const execution = toolExecutions[i];
    if (!isVisibleToolExecutionRecord(execution)) {
      continue;
    }
    const reason = resolveToolReason(execution);
    if (reason) {
      return { text: reason, timestamp: toTimestampMs(execution.timestamp) };
    }
  }

  return undefined;
};

// A chat started by another chat opens with a fixed wrapper around the request. The row
// should preview the request itself, not "You are being invoked via `p1_chat`…".
const stripInvocationPreamble = (text: string): string => {
  if (!text.startsWith('You are being invoked via `p1_chat`')) return text;
  const request = text.indexOf('User Request:');
  return request >= 0 ? text.slice(request + 'User Request:'.length).trimStart() : text;
};

const resolveRecentConversationPreviewParts = (
  summary: P1ChatConversationSummary | undefined,
  conversation?: SessionConversation
): RecentConversationPreviewParts => {
  const sessionContextRecord =
    summary?.sessionContext && typeof summary.sessionContext === 'object'
      ? asRecord(summary.sessionContext)
      : null;

  let firstMessage = pickNonEmptyString(sessionContextRecord?.recentPreviewFirstMessage);
  let latestMessage = pickNonEmptyString(sessionContextRecord?.recentPreviewLatestMessage);
  let latestFromAssistant = false;
  const fallbackText = pickNonEmptyString(summary?.preview);

  let latestIsReasoning = sessionContextRecord?.recentPreviewLatestIsReasoning === true;

  if ((!firstMessage || !latestMessage) && fallbackText && fallbackText.includes('->')) {
    const separatorIndex = fallbackText.indexOf('->');
    if (separatorIndex > 0 && separatorIndex < fallbackText.length - 2) {
      const parsedFirst = fallbackText.slice(0, separatorIndex).trim();
      const parsedLatest = fallbackText.slice(separatorIndex + 2).trim();
      if (!firstMessage && parsedFirst.length > 0) {
        firstMessage = parsedFirst;
      }
      if (!latestMessage && parsedLatest.length > 0) {
        latestMessage = parsedLatest;
      }
    }
  }

  if (conversation) {
    const liveContext = asRecord(conversation.sessionContext);
    const visibleMessages = Array.isArray(conversation.messages)
      ? conversation.messages.filter(
          message =>
            message &&
            message.hidden !== true &&
            typeof message.content === 'string' &&
            message.content.trim().length > 0
        )
      : [];

    const liveFirstUserMessage = visibleMessages.find(message => message.role === 'user');
    const liveLatestAssistantMessage = [...visibleMessages]
      .reverse()
      .find(message => message.role === 'assistant');

    if (liveFirstUserMessage?.content) {
      firstMessage = liveFirstUserMessage.content.trim();
    }

    let latestTimestamp: number | null = null;
    if (liveLatestAssistantMessage?.content) {
      latestMessage = liveLatestAssistantMessage.content.trim();
      latestFromAssistant = true;
      latestTimestamp = toTimestampMs(liveLatestAssistantMessage.timestamp);
      const messageMetadata =
        liveLatestAssistantMessage.metadata &&
        typeof liveLatestAssistantMessage.metadata === 'object'
          ? (liveLatestAssistantMessage.metadata as Record<string, unknown>)
          : null;
      latestIsReasoning =
        liveLatestAssistantMessage.messageType === 'thought' ||
        messageMetadata?.isReasoning === true;
    }

    const liveDialogContent = pickNonEmptyString(liveContext?.lastDialogContent);
    const liveDialogTimestamp = toTimestampMs(liveContext?.lastDialogUpdatedAt);
    if (
      liveDialogContent &&
      (!liveLatestAssistantMessage ||
        (liveDialogTimestamp !== null &&
          (latestTimestamp === null || liveDialogTimestamp > latestTimestamp)))
    ) {
      latestMessage = liveDialogContent;
      latestFromAssistant = false;
      latestIsReasoning = liveContext?.lastDialogKind === 'reasoning';
      latestTimestamp = liveDialogTimestamp;
    }

    const liveToolReason = resolveLatestVisibleToolReason(conversation.toolExecutions);
    if (
      liveToolReason &&
      ((!liveLatestAssistantMessage && !liveDialogContent) ||
        (liveToolReason.timestamp !== null &&
          (latestTimestamp === null || liveToolReason.timestamp > latestTimestamp)))
    ) {
      latestMessage = liveToolReason.text;
      latestFromAssistant = false;
      latestIsReasoning = false;
    }
  }

  return {
    firstMessage,
    latestMessage,
    latestFromAssistant,
    latestIsReasoning,
    fallbackText,
  };
};

/*
const normalizePausedAction = (
  input: ActivePausedAction | SessionPausedAction | null | undefined
): SessionPausedAction | null => {
  if (!input) {
    return input ?? null;
  }

  if (input.createdAt instanceof Date) {
    return input as SessionPausedAction;
  }

  const createdAt =
    typeof input.createdAt === 'string'
      ? new Date(input.createdAt)
      : new Date(input.createdAt ?? Date.now());
  const updatedAt = input.updatedAt
    ? typeof input.updatedAt === 'string'
      ? new Date(input.updatedAt)
      : new Date(input.updatedAt)
    : undefined;

  return {
    id: input.id,
    type: input.type,
    status: input.status,
    createdAt,
    updatedAt,
    employeeId: input.employeeId || 'unknown-agent',
    sessionId: input.sessionId,
    tool: input.tool
      ? {
          name: input.tool.name,
          resolvedId: input.tool.resolvedId,
          arguments: input.tool.arguments,
        }
      : undefined,
    message: input.message,
  };
};
*/

interface RecentConversationsPanelProps {
  onAskOncall?: () => void;
  askingOncall?: boolean;
  employeeId?: string | null;
  onConversationClick?: (
    summary: P1ChatConversationSummary,
    context: RecentConversationContext
  ) => void;
  getConversationHref?: (
    summary: P1ChatConversationSummary,
    context: RecentConversationContext
  ) => string | undefined;
  isConversationHighlighted?: (
    summary: P1ChatConversationSummary,
    context: RecentConversationContext
  ) => boolean;
  title?: string;
  emptyStateMessage?: string;
  customEntries?: CustomConversationEntry[];
  includeRecentHistory?: boolean;
  includeActiveSessions?: boolean;
  includeTaskConversations?: boolean;
  hideHeader?: boolean;
  /** The header search bar types the query; the panel shows no search field of its own. */
  externalSearch?: boolean;
  /** Put the cursor in the search field on open (the phone search button). */
  autoFocusSearch?: boolean;
  pickerLayout?: boolean;
  compact?: boolean;
  employeeStreams?: readonly RemoteHeaderDeviceOption[];
  selectedEmployeeDeviceId?: string;
  onEmployeeSelect?: (deviceId: string, employeeId: string) => void;
}

type ConversationSearchDeepLinkEventDetail = {
  query?: string;
  employeeId?: string;
};

const allEmployeesScope: RecentChatScope = {};
const NO_CUSTOM_ENTRIES: CustomConversationEntry[] = [];

const pickerTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const pickerDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function PickerAvatar({ src }: { src?: string | null }) {
  return (
    <span aria-hidden="true" className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-neutral-200 bg-neutral-100 text-neutral-500">
      <MessageCircle size={18} />
      {src ? <EmployeeStreamThumbnail src={src} className="absolute inset-0 h-full w-full rounded-full" /> : null}
    </span>
  );
}

export const RecentConversationsPanel = memo(function RecentConversationsPanel({
  onAskOncall,
  askingOncall,
  employeeId,
  onConversationClick,
  getConversationHref,
  isConversationHighlighted,
  title,
  emptyStateMessage,
  customEntries = NO_CUSTOM_ENTRIES,
  includeRecentHistory = true,
  includeActiveSessions = true,
  includeTaskConversations = true,
  hideHeader = false,
  externalSearch = false,
  autoFocusSearch = false,
  pickerLayout = false,
  compact = false,
  selectedEmployeeDeviceId,
  onEmployeeSelect,
}: RecentConversationsPanelProps) {
  const { t } = useTypedTranslation();
  const starredPickerScrollRef = React.useRef<HTMLDivElement>(null);
  const pathname = useCurrentPathname();
  const resolvedTitle = title ?? t('chat.chats');
  const resolvedEmptyStateMessage = emptyStateMessage ?? t('chat.noRecentSessions');
  const { connectionState } = useActiveSessionsConnectionState();
  const sseConnected = connectionState === 'connected';
  const summaries = useSessionHistoryStore(state => state.summaries);
  const defaultSummaries = useSessionHistoryStore(state => state.defaultSummaries);
  const hasMore = useSessionHistoryStore(state => state.hasMore);
  const nextHistoryOffset = useSessionHistoryStore(state => state.nextOffset);
  const loading = useSessionHistoryStore(state => state.loading);
  const recentHistoryError = useSessionHistoryStore(state => state.recentHistoryError);
  const loadRecentConversations = useSessionHistoryStore(state => state.loadRecentConversations);
  const viewedUpdates = useWebChatDockStore(state => state.viewedUpdates);
  const viewedUpdateEpoch = useWebChatDockStore(state => state.viewedUpdateEpoch);
  const refreshViewedUpdate = useWebChatDockStore(state => state.refreshViewedUpdate);
  const isRemoteWorkspaceContext = React.useMemo(() => {
    return getRemoteRuntime().enabled && !isCustomerHostGuestView();
  }, []);
  const remoteScopeDeviceId = useRemoteScopeStore(state => state.deviceId);
  const remoteRouteDeviceId = useRemoteRouteStore(state => state.deviceId);
  const effectiveRemoteDeviceId = remoteScopeDeviceId || remoteRouteDeviceId;
  const selectedEmployeeScope = React.useMemo(
    () => ({
      deviceId:
        selectedEmployeeDeviceId?.trim() ||
        (isRemoteWorkspaceContext ? effectiveRemoteDeviceId : null),
      employeeId: employeeId?.trim() || null,
    }),
    [
      selectedEmployeeDeviceId,
      effectiveRemoteDeviceId,
      isRemoteWorkspaceContext,
      employeeId,
    ]
  );
  const remoteAccountLabel = useRemoteBootstrapStore(state => state.remoteAccountLabel);
  const { filters, updateFilters } = useRecentChatFilters(remoteAccountLabel);
  const employeeScope = filters.employee === 'selected' ? selectedEmployeeScope : allEmployeesScope;
  const matchesParticipants = React.useCallback(
    (summary: P1ChatConversationSummary) =>
      !isRemoteWorkspaceContext ||
      matchesRecentChatParticipants(summary, filters.participants, remoteAccountLabel),
    [isRemoteWorkspaceContext, filters.participants, remoteAccountLabel]
  );
  const [filtersOpen, setFiltersOpen] = React.useState(false);
  const filterButtonRef = React.useRef<HTMLButtonElement>(null);
  const closeFilterMenu = React.useCallback(() => {
    setFiltersOpen(false);
    filterButtonRef.current?.focus();
  }, []);
  const [taskFilterState, setTaskFilterState] = React.useState<{
    scope: string;
    value: Record<string, RecentChatTaskMetadata>;
  }>({ scope: '', value: {} });
  const taskFilterScope = JSON.stringify([remoteAccountLabel, employeeScope]);
  const taskFilterMetadata = taskFilterState.scope === taskFilterScope ? taskFilterState.value : {};
  const isSharedRemoteWorkspaceContext = isRemoteWorkspaceContext;
  const remoteWorkspaceAuthReady = !isRemoteWorkspaceContext || Boolean(remoteAccountLabel);
  const remoteRouteSessionId = useRemoteRouteStore(state => state.sessionId);
  const selectedConversationId = React.useMemo(
    () => remoteRouteSessionId || resolveSelectedConversationIdFromPath(pathname),
    [pathname, remoteRouteSessionId]
  );
  const accountDevices = useRemoteBootstrapStore(state => state.remoteHeaderDevices);
  const refreshEmployeeDevices = useRemoteBootstrapStore(
    state => state.onRefreshRemoteHeaderDevices
  );
  const employeeDeviceRefreshRequestedRef = React.useRef(false);
  React.useEffect(() => {
    if (
      !isRemoteWorkspaceContext ||
      !onEmployeeSelect ||
      !refreshEmployeeDevices ||
      employeeDeviceRefreshRequestedRef.current
    ) {
      return;
    }
    employeeDeviceRefreshRequestedRef.current = true;
    void Promise.resolve(refreshEmployeeDevices()).catch(() => {
      employeeDeviceRefreshRequestedRef.current = false;
    });
  }, [isRemoteWorkspaceContext, onEmployeeSelect, refreshEmployeeDevices]);
  const recentConversationsIdentityKey = React.useMemo(() => {
    const normalizedEmployeeId = employeeId?.trim() || null;
    if (isRemoteWorkspaceContext) {
      return JSON.stringify({
        remote: true,
        account: remoteAccountLabel,
        devices: accountDevices.map(device => device.deviceId).sort(),
        employeeScope,
        employeeFilter: filters.employee,
        filteredEmployeeId: filters.employee === 'selected' ? normalizedEmployeeId : null,
      });
    }

    return JSON.stringify({
      remote: false,
      employeeId: normalizedEmployeeId,
      employeeFilter: filters.employee,
    });
  }, [
    employeeId,
    isRemoteWorkspaceContext,
    remoteAccountLabel,
    accountDevices,
    employeeScope,
    filters.employee,
  ]);
  const lastIdentityFetchKeyRef = React.useRef<string | null>(null);
  const historyFetchInFlightRef = React.useRef(false);
  const lastHistoryPageAttemptRef = React.useRef<string | null>(null);
  const lastResumeRefreshAtRef = React.useRef(0);
  const fetchSummaries = React.useCallback(
    async (limit: number, offset = 0, options?: { force?: boolean; retryDeniedTargets?: boolean }) => {
      const requestStartedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const requestId = Math.random().toString(36).slice(2, 10);
      const normalizedOffset = Math.max(0, offset);
      if (options?.force) lastHistoryPageAttemptRef.current = null;
      console.debug('[RecentConversationsPanel] fetchSummaries:start', {
        requestId,
        limit,
        normalizedOffset,
        isRemoteWorkspaceContext,
        isSharedRemoteWorkspaceContext,
        remoteWorkspaceAuthReady,
        runtime: getRemoteRuntime(),
      });
      historyFetchInFlightRef.current = true;
      try {
        const result = await loadRecentConversations(
          limit,
          filters.employee === 'selected' ? employeeId?.trim() || undefined : undefined,
          normalizedOffset,
          {
            ...(options?.force ? { force: true } : {}),
            ...(options?.retryDeniedTargets ? { retryDeniedTargets: true } : {}),
            ...(isRemoteWorkspaceContext && employeeScope.deviceId
              ? {
                  employeeScope: {
                    deviceId: employeeScope.deviceId,
                  },
                }
              : {}),
          }
        );
        console.debug('[RecentConversationsPanel] fetchSummaries:done', {
          requestId,
          limit,
          normalizedOffset,
          isRemoteWorkspaceContext,
          isSharedRemoteWorkspaceContext,
          remoteWorkspaceAuthReady,
          elapsedMs: Math.round(
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - requestStartedAt
          ),
        });
        return result;
      } finally {
        historyFetchInFlightRef.current = false;
      }
    },
    [
      employeeId,
      filters.employee,
      isRemoteWorkspaceContext,
      isSharedRemoteWorkspaceContext,
      loadRecentConversations,
      remoteWorkspaceAuthReady,
      employeeScope,
    ]
  );
  const activeSessionsMap = useSessionStreamingStore(state => state.activeSessions);
  const isStoreSessionActive = useSessionStreamingStore(state => state.isActive);
  const endedSessionsMap = useSessionStreamingStore(state => state.endedSessions);
  const getStoreActivityState = useSessionStreamingStore(state => state.getActivityState);
  const conversations = useSessionConversationStore(state => state.conversations);
  const [searchResults, setSearchResults] = React.useState<ConversationSearchResult[]>([]);
  const [searchResultScope, setSearchResultScope] = React.useState<{ identity: string; query: string } | null>(null);
  const searchGenerationRef = React.useRef(0);
  const searchIdentityRef = React.useRef(recentConversationsIdentityKey);
  searchIdentityRef.current = recentConversationsIdentityKey;
  const [taskPresentationBySessionId, setTaskPresentationBySessionId] = React.useState<
    Record<string, PersistedTaskPresentationMetadata>
  >({});
  type TaskPresentationRead = Promise<{
    metadata: PersistedTaskPresentationMetadata;
    filters: RecentChatTaskMetadata;
  } | null>;
  const taskPresentationReads = React.useRef(new Map<string, TaskPresentationRead>());
  const taskPresentationCandidates = React.useMemo(
    () => [
      ...summaries.filter(summary => matchesRecentChatScope(summary, employeeScope)),
      ...customEntries
        .map(entry => entry.summary)
        .filter(summary => matchesRecentChatScope(summary, employeeScope)),
      ...(defaultSummaries ?? []).filter(summary => matchesRecentChatScope(summary, employeeScope)),
      ...(searchResultScope?.identity === recentConversationsIdentityKey ? searchResults : []).map(result => ({
        id: result.sessionId,
        employeeId: result.employeeId,
        sessionContext: {
          deviceId: employeeScope.deviceId,
        },
      })),
    ],
    [customEntries, searchResults, searchResultScope, recentConversationsIdentityKey, summaries, defaultSummaries, employeeScope]
  );
  React.useEffect(() => {
    let cancelled = false;
    const pending = new Map<string, {
      sessionId: string;
      read: TaskPresentationRead;
    }>();
    for (const summary of taskPresentationCandidates) {
      const taskId = resolveSessionTaskId({
        id: summary.id,
        sessionContext: summary.sessionContext as SessionConversation['sessionContext'],
      });
      if (!taskId) continue;

      const context = summary.sessionContext as Record<string, unknown> | undefined;
      const deviceId =
        typeof context?.deviceId === 'string' ? context.deviceId : effectiveRemoteDeviceId;
      const lookupKey = JSON.stringify([
        recentConversationsIdentityKey, taskFilterScope, deviceId, summary.employeeId, taskId,
      ]);
      let read = taskPresentationReads.current.get(lookupKey);
      if (!read) {
        // A refreshed list can subscribe to an existing read while the request is in flight.
        read = executeTool({
          toolName: 'p1_task',
          args: { action: 'get', taskId },
          persistExecution: false,
          x_aglit_ai_tool_reason: 'Resolve recent task title from Console',
          ...(summary.employeeId ? { employeeId: summary.employeeId } : {}),
          ...(deviceId ? { deviceId } : {}),
        }).then(result => {
          if (!result.success) throw new Error(result.error || 'p1_task get was unsuccessful');
          return {
            metadata: readPersistedTaskPresentationMetadata(result.data?.task),
            filters: recentChatTaskMetadata(result.data?.task),
          };
        }).catch(error => {
          console.warn('[RecentConversations] Task title read failed', {
            taskId,
            deviceId,
            employeeId: summary.employeeId,
            reason: error instanceof Error ? error.message : String(error),
          });
          // Forget the failure after a pause so a later list refresh reads again
          // without re-requesting an unreachable computer on every refresh.
          window.setTimeout(() => taskPresentationReads.current.delete(lookupKey), 60_000);
          return null;
        });
        taskPresentationReads.current.set(lookupKey, read);
      }
      pending.set(JSON.stringify([lookupKey, summary.id]), { sessionId: summary.id, read });
    }
    if (pending.size === 0) return;

    void Promise.all(Array.from(pending.values(), async ({ sessionId, read }) => {
      const result = await read;
      return result ? { sessionId, ...result } : null;
    })).then(resolved => {
      if (cancelled) return;
      // Cached reads return the same metadata objects. Reapplying them must
      // not schedule another render when the list's inputs are unchanged.
      setTaskFilterState(previous => {
        const sameScope = previous.scope === taskFilterScope;
        const next = sameScope ? { ...previous.value } : {};
        let changed = !sameScope;
        for (const item of resolved) {
          if (item && next[item.sessionId] !== item.filters) {
            next[item.sessionId] = item.filters;
            changed = true;
          }
        }
        return changed ? { scope: taskFilterScope, value: next } : previous;
      });
      setTaskPresentationBySessionId(previous => {
        const next = { ...previous };
        let changed = false;
        for (const item of resolved) {
          if ((item?.metadata.title || item?.metadata.ticketLabel) &&
              next[item.sessionId] !== item.metadata) {
            next[item.sessionId] = item.metadata;
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [
    effectiveRemoteDeviceId,
    recentConversationsIdentityKey,
    taskPresentationCandidates,
    taskFilterScope,
  ]);
  React.useEffect(() => subscribeTaskCompletion(({ taskId, status, resolution }) => {
    for (const [key, read] of taskPresentationReads.current) {
      if (JSON.parse(key)[4] !== taskId) continue;
      taskPresentationReads.current.set(key, read.then(result => result && ({
        ...result,
        metadata: { ...result.metadata, status, resolution },
      })));
    }
    setTaskPresentationBySessionId(previous => {
      const next = { ...previous };
      for (const candidate of taskPresentationCandidates) {
        if (next[candidate.id] && resolveSessionTaskId({
          id: candidate.id, sessionContext: candidate.sessionContext as SessionConversation['sessionContext'],
        }) === taskId) {
          next[candidate.id] = { ...next[candidate.id], status, resolution };
        }
      }
      return next;
    });
  }), [taskPresentationCandidates]);
  const dockChats = useWebChatDockStore(state => state.chats);
  const streamingSessionEntries = React.useMemo(
    () => Object.entries(activeSessionsMap),
    [activeSessionsMap]
  );
  const shouldDisplayActiveSession = React.useCallback(
    (sessionId: string): boolean => {
      if (isTaskBackedSessionId(sessionId)) {
        return true;
      }
      if (activeSessionsMap[sessionId]?.showInRecentConversations === true ||
          activeSessionsMap[sessionId]?.awaitingUserMessage === true ||
          activeSessionsMap[sessionId]?.hasPendingApproval === true) {
        return true;
      }
      const conversation = conversations[sessionId];
      return Boolean(
        conversation?.messages?.some(message => message.role === 'user' && message.hidden !== true)
      );
    },
    [activeSessionsMap, conversations]
  );
  const visibleStreamingSessionEntries = React.useMemo(
    () =>
      streamingSessionEntries.filter(([sessionId, session]) => {
        if (session.prewarm === true) {
          return false;
        }
        return shouldDisplayActiveSession(sessionId);
      }),
    [streamingSessionEntries, shouldDisplayActiveSession]
  );

  const runningSessionEntries = React.useMemo(
    () =>
      visibleStreamingSessionEntries.filter(([sessionId, session]) => {
        return isStoreSessionActive(sessionId) || isSessionEntryActive(session);
      }),
    [visibleStreamingSessionEntries, isStoreSessionActive]
  );
  React.useEffect(() => {
    if (process.env.NODE_ENV === 'production') {
      return;
    }
    console.debug('[RecentConversationsPanel] render-state', {
      summariesCount: summaries.length,
      runningSessionsCount: runningSessionEntries.length,
      customEntriesCount: customEntries.length,
      loading,
      hasMore,
      isRemoteWorkspaceContext,
      isSharedRemoteWorkspaceContext,
      remoteWorkspaceAuthReady,
    });
  }, [
    customEntries.length,
    hasMore,
    isRemoteWorkspaceContext,
    isSharedRemoteWorkspaceContext,
    loading,
    remoteWorkspaceAuthReady,
    runningSessionEntries.length,
    summaries.length,
  ]);
  /*
  const cancelProviderSession = React.useCallback(
    async (sessionId: string, employeeId?: string | null) => {
      if (!sessionId) {
        return;
      }
      const result = await executeTool({
        toolName: 'p1_system',
        args: { action: 'stop_session', sessionId },
        x_aglit_ai_tool_reason: 'Stop chat session from Console',
        employeeId: employeeId ?? undefined,
      });
      if (!result.success) {
        throw new Error(result.error || 'Session cancellation reported failure');
      }
    },
    []
  );
  const { success: showSuccess, error: showError } = useToast();
  const [showStopConfirm, setShowStopConfirm] = React.useState(false);
  const [isStoppingAll, setIsStoppingAll] = React.useState(false);
  const [showApprovalDialog, setShowApprovalDialog] = React.useState(false);
  const [approvalPage, setApprovalPage] = React.useState(0);
  */
  const [isLoadingMoreHistory, setIsLoadingMoreHistory] = React.useState(false);

  // Search state
  const [searchQuery, setSearchQuery] = React.useState('');
  const [isSearching, setIsSearching] = React.useState(false);
  const [showSearchResults, setShowSearchResults] = React.useState(false);
  const searchDebounceRef = React.useRef<NodeJS.Timeout | null>(null);

  // Load conversations on mount and when the recents identity changes.
  React.useEffect(() => {
    if (!includeRecentHistory || (isSharedRemoteWorkspaceContext && !remoteWorkspaceAuthReady)) {
      if (includeRecentHistory && isSharedRemoteWorkspaceContext && !remoteWorkspaceAuthReady) {
        console.debug('[RecentConversationsPanel] initial recents fetch skipped: auth not ready', {
          runtime: getRemoteRuntime(),
        });
      }
      return;
    }

    if (lastIdentityFetchKeyRef.current === recentConversationsIdentityKey) {
      return;
    }

    lastIdentityFetchKeyRef.current = recentConversationsIdentityKey;
    void fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0).then(({ success }) => {
      if (!success && lastIdentityFetchKeyRef.current === recentConversationsIdentityKey) {
        lastIdentityFetchKeyRef.current = null;
      }
    });
  }, [
    fetchSummaries,
    includeRecentHistory,
    isRemoteWorkspaceContext,
    isSharedRemoteWorkspaceContext,
    recentConversationsIdentityKey,
    remoteWorkspaceAuthReady,
  ]);

  // Catch up once per reconnection without interrupting pagination on rerenders. The
  // device is often still settling when the stream reconnects (for example after a
  // Staging release switch), so a transient failure retries until the catch-up lands.
  const wasSseConnectedRef = React.useRef(sseConnected);
  React.useEffect(() => {
    const reconnected = sseConnected && !wasSseConnectedRef.current;
    wasSseConnectedRef.current = sseConnected;
    if (!includeRecentHistory || !reconnected) return;
    let cancelled = false;
    let timer: number | undefined;
    let attempts = 0;
    const catchUp = async () => {
      if (cancelled) return;
      const result = await fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true });
      if (!cancelled && !result.success && result.retryAfterMs && ++attempts < 5) {
        timer = window.setTimeout(() => void catchUp(), result.retryAfterMs);
      }
    };
    void catchUp();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [fetchSummaries, includeRecentHistory, sseConnected]);

  // Native CLI files and background imports do not emit live chat events.
  // Keep a slower inventory refresh even while SSE is connected.
  React.useEffect(() => {
    if (!includeRecentHistory) {
      return;
    }
    let cancelled = false;
    let timer: number | undefined;
    const refreshDelay = sseConnected ? 15000 : 5000;
    let failureDelay = refreshDelay;
    // Quick retries cover a restart or a dropped channel socket; a device that stays
    // unreachable falls back to the normal backoff so it does not load the gateway.
    let quickRetries = 0;
    const refresh = async () => {
      if (cancelled) return;
      if (isPageActiveForRecentConversationPolling() && !historyFetchInFlightRef.current) {
        try {
          const { success, retryAfterMs } = await fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true });
          // A briefly unreachable device retries when it answers again; other failures back off.
          if (success) quickRetries = 0;
          failureDelay = success
            ? refreshDelay
            : retryAfterMs && quickRetries++ < 3
              ? Math.min(retryAfterMs, refreshDelay)
              : Math.min(failureDelay * 2, 60000);
        } catch {
          failureDelay = Math.min(failureDelay * 2, 60000);
        }
      }
      // Schedule after completion so a slow device cannot accumulate requests.
      if (!cancelled) timer = window.setTimeout(() => void refresh(), failureDelay);
    };
    timer = window.setTimeout(() => void refresh(), failureDelay);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    includeRecentHistory,
    sseConnected,
    fetchSummaries,
  ]);

  React.useEffect(() => {
    if (!includeRecentHistory) {
      return;
    }

    let pendingResumeRefresh: ReturnType<typeof scheduleForegroundResume> | null = null;

    const handlePageResume = () => {
      pendingResumeRefresh?.cancel();
      pendingResumeRefresh = scheduleForegroundResume(() => {
        if (!isPageActiveForRecentConversationPolling()) {
          return;
        }
        const now = Date.now();
        if (historyFetchInFlightRef.current || now - lastResumeRefreshAtRef.current < 2000) {
          return;
        }
        lastResumeRefreshAtRef.current = now;
        void fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true });
      });
    };

    if (!isElectronDesktopShell()) {
      window.addEventListener('focus', handlePageResume);
      document.addEventListener('visibilitychange', handlePageResume);
    }

    return () => {
      pendingResumeRefresh?.cancel();
      if (!isElectronDesktopShell()) {
        window.removeEventListener('focus', handlePageResume);
        document.removeEventListener('visibilitychange', handlePageResume);
      }
    };
  }, [fetchSummaries, includeRecentHistory]);

  // Track previous active session count to detect when sessions complete
  const prevActiveCountRef = React.useRef<number>(0);

  // Refresh conversations when sessions complete
  React.useEffect(() => {
    if (!includeRecentHistory) {
      prevActiveCountRef.current = runningSessionEntries.length;
      return;
    }

    const currentActiveIds = runningSessionEntries.map(([sessionId]) => sessionId);
    const currentActiveCount = currentActiveIds.length;
    const prevActiveCount = prevActiveCountRef.current;

    if (prevActiveCount > 0 && currentActiveCount === 0) {
      void fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true });
    }

    if (prevActiveCount > currentActiveCount) {
      void fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true });
    }

    prevActiveCountRef.current = currentActiveCount;
  }, [fetchSummaries, includeRecentHistory, runningSessionEntries]);

  const displaySummaries = React.useMemo(() => {
    const entries = new Map<
      string,
      {
        summary: P1ChatConversationSummary;
        isActive: boolean;
        isSynthetic: boolean;
        activeEntry?: ActiveSessionEntry;
        source?: 'history' | 'active' | 'custom';
        customTag?: CustomConversationTag;
        metadata?: Record<string, any>;
        disabled?: boolean;
      }
    >();
    const sourceSummaries = includeRecentHistory
      ? summaries.filter(summary => !isRemoteWorkspaceContext || summary.sessionContext?.nativeHistory === true ||
          Boolean(conversationAttentionLabel(summary, activeSessionsMap[summary.id])))
      : [];

    const historyKey = (sessionId: string, employeeId: string, deviceId: unknown) =>
      JSON.stringify([deviceId ?? null, employeeId, sessionId]);
    const historyByKey = new Map(sourceSummaries.map(summary => [
      historyKey(summary.id, summary.employeeId, summary.sessionContext?.deviceId), summary,
    ] as const));
    const selectedHistoryBySource = new Map<string, P1ChatConversationSummary>();
    for (const summary of sourceSummaries) {
      const context = summary.sessionContext;
      if (context?.nativeHistory === true && context.nativeSelected === true &&
          typeof context.nativeSourceSessionId === 'string' && context.nativeSourceSessionId !== summary.id) {
        selectedHistoryBySource.set(
          historyKey(context.nativeSourceSessionId, summary.employeeId, context.deviceId), summary
        );
      }
    }

    for (const summary of sourceSummaries) {
      const deviceId = summary.sessionContext?.deviceId;
      if (summary.sessionContext?.nativeHistory !== true &&
          selectedHistoryBySource.has(historyKey(summary.id, summary.employeeId, deviceId))) continue;
      const nativeSourceSessionId = summary.sessionContext?.nativeSourceSessionId;
      const sourceSessionId = summary.sessionContext?.nativeSelected === true && typeof nativeSourceSessionId === 'string'
        ? nativeSourceSessionId : summary.id;
      const sourceKey = historyKey(sourceSessionId, summary.employeeId, deviceId);
      const sourceSummary = selectedHistoryBySource.get(sourceKey) === summary
        ? historyByKey.get(sourceKey) : undefined;
      const cached = conversations[sourceSessionId] ?? conversations[summary.id];
      const liveConversation = cached?.employeeId === summary.employeeId &&
        cached.sessionContext?.deviceId === deviceId ? cached : undefined;
      const lifecycleSessionId = activeSessionsMap[sourceSessionId] || endedSessionsMap[sourceSessionId]
        ? sourceSessionId : summary.id;
      const activeEntry = activeSessionsMap[lifecycleSessionId];
      const taskPresentation = taskPresentationBySessionId[summary.id];
      const taskTitle = taskPresentation?.title?.trim() || '';
      const normalizedSummary: P1ChatConversationSummary = {
        ...summary,
        ...(sourceSummary && conversationAttentionLabel(sourceSummary) ? {
          pausedAction: sourceSummary.pausedAction,
          hasPendingApproval: sourceSummary.hasPendingApproval ?? sourceSummary.sessionContext?.hasPendingApproval === true,
          awaitingUserMessage: sourceSummary.awaitingUserMessage ?? sourceSummary.sessionContext?.awaitingUserMessage === true,
        } : {}),
        ...(liveConversation ? {
          pausedAction: rowPausedAction(liveConversation.pausedAction),
          hasPendingApproval: liveConversation.sessionContext?.hasPendingApproval === true,
        } : {}),
        title: taskTitle || resolveRowTitle(summary, summary.title),
      };
      // History supplies a display fallback only before the shared lifecycle store has a record.
      const isActiveFromSummary = isSummaryActive(summary);
      entries.set(summary.id, {
        summary: normalizedSummary,
        activeEntry,
        isActive:
          activeSessionsMap[lifecycleSessionId] || endedSessionsMap[lifecycleSessionId]
            ? getStoreActivityState(lifecycleSessionId).isRunActive
            : isActiveFromSummary,
        isSynthetic: false,
        source: 'history',
      });
    }

    const coerceToISOString = (input: Date | string | number): string =>
      input instanceof Date
        ? input.toISOString()
        : typeof input === 'string'
          ? input
          : new Date(input).toISOString();

    if (includeActiveSessions) {
      visibleStreamingSessionEntries.forEach(([sessionId, activeEntry]) => {
        const activeDeviceId = activeEntry.deviceId?.trim() || conversations[sessionId]?.sessionContext?.deviceId;
        if (activeEntry.employeeId && selectedHistoryBySource.has(historyKey(sessionId, activeEntry.employeeId, activeDeviceId))) return;
        if (includeRecentHistory && isRemoteWorkspaceContext &&
            conversations[sessionId]?.sessionContext?.nativeHistory !== true && !entries.has(sessionId) &&
            !activeEntry.awaitingUserMessage && !activeEntry.hasPendingApproval) return;
        const existing = entries.get(sessionId);
        const persistedContext = existing?.summary.sessionContext ?? conversations[sessionId]?.sessionContext;
        const ownerDeviceId = activeEntry.deviceId?.trim() ||
          (typeof persistedContext?.deviceId === 'string' ? persistedContext.deviceId.trim() : '');
        // A lifecycle row may outlive its history page. Retain its authenticated
        // target; an unknown remote owner must not become the selected employee.
        if (isRemoteWorkspaceContext && !existing && !ownerDeviceId) return;
        const lastActivity = activeEntry.lastActivity ?? activeEntry.startedAt;
        // Live lifecycle fields are authoritative, including explicit false/null on resolution.
        const pausedAction = rowPausedAction(activeEntry.pausedAction !== undefined
          ? activeEntry.pausedAction : existing?.summary.pausedAction);
        const pendingFlag = activeEntry.hasPendingApproval ??
          Boolean(pausedAction?.status === 'pending' && pausedAction.type !== 'manual');
        const awaitingUserMessage = activeEntry.awaitingUserMessage ??
          (pausedAction?.status === 'pending' && pausedAction.type === 'manual');
        const isSessionActive = isStoreSessionActive(sessionId);

        const syntheticSummary: P1ChatConversationSummary = existing?.summary ?? {
          id: sessionId,
          employeeId: activeEntry.employeeId || 'unknown-agent',
          agentName:
            activeEntry.agentName || activeEntry.employeeId || t('common.sidebar.activeSession'),
          title: resolveRowTitle(
            {
              id: sessionId,
              employeeId: activeEntry.employeeId || 'unknown-agent',
              agentName: activeEntry.agentName || activeEntry.employeeId || '',
              title: activeEntry.title,
              lastActivity: coerceToISOString(lastActivity),
              messageCount: 0,
              toolExecutionCount: 0,
              hasErrors: false,
              sessionContext: existing?.summary.sessionContext,
            } as P1ChatConversationSummary,
            t('common.sidebar.activeSession')
          ),
          lastActivity: coerceToISOString(lastActivity),
          messageCount: 0,
          toolExecutionCount: 0,
          hasErrors: false,
          hasPendingApproval: pendingFlag,
          pausedAction,
          preview: undefined,
          status: 'active',
          sessionContext: {
            ...persistedContext,
            ...(ownerDeviceId ? { deviceId: ownerDeviceId } : {}),
          } as P1ChatConversationSummary['sessionContext'],
        };

        const activeExecutionStatus = activeEntry.executionStatus;
        const executionStatus =
          activeExecutionStatus === 'running' ||
          activeExecutionStatus === 'queued' ||
          activeExecutionStatus === 'resuming' ||
          activeExecutionStatus === 'interrupted' ||
          activeExecutionStatus === 'unfinished' ||
          activeExecutionStatus === 'blocked' ||
          activeExecutionStatus === 'completed'
            ? activeExecutionStatus
            : undefined;

        const mergedSummary: P1ChatConversationSummary = existing
          ? {
              ...existing.summary,
              // Keep the persisted history title aligned with the title shown after opening.
              // Active-session titles can lag behind chat and task renames.
              title: resolveRowTitle(existing.summary, activeEntry.title),
              agentName:
                existing.summary.agentName || activeEntry.agentName || existing.summary.employeeId,
              lastActivity: activeEntry.lastActivity
                ? coerceToISOString(activeEntry.lastActivity)
                : existing.summary.lastActivity,
              hasPendingApproval: pendingFlag,
              pausedAction,
              executionStatus: executionStatus ?? existing.summary.executionStatus,
            }
          : {
              ...syntheticSummary,
              hasPendingApproval: pendingFlag,
              pausedAction,
              executionStatus,
            };

        const mergedMetadata = existing?.metadata ? { ...existing.metadata } : undefined;

        entries.set(sessionId, {
          summary: {
            ...mergedSummary,
            hasPendingApproval: pendingFlag,
            awaitingUserMessage,
            sessionContext: { ...mergedSummary.sessionContext, awaitingUserMessage },
            pausedAction,
          },
          isActive: isSessionActive,
          isSynthetic: !existing,
          activeEntry,
          source: existing?.source ?? 'active',
          customTag: existing?.customTag,
          metadata: mergedMetadata,
          disabled: existing?.disabled,
        });
      });
    }

    customEntries.forEach(entry => {
      if (includeRecentHistory && isRemoteWorkspaceContext && entry.summary.sessionContext?.nativeHistory !== true) return;
      if (!entry || !entry.summary) {
        return;
      }

      const summary: P1ChatConversationSummary = {
        ...entry.summary,
      };

      const context = entry.context ?? {};
      entries.set(summary.id, {
        summary,
        isActive: Boolean(context.isActive),
        isSynthetic: context.isSynthetic ?? true,
        activeEntry: context.activeEntry,
        source: context.source ?? 'custom',
        customTag: context.customTag,
        metadata: context.metadata,
        disabled: context.disabled,
      });
    });

    const sorted = Array.from(entries.values()).sort((a, b) => {
      const aTime = getLastMessageActivityMs(a.summary, a.activeEntry, conversations[a.summary.id]);
      const bTime = getLastMessageActivityMs(b.summary, b.activeEntry, conversations[b.summary.id]);
      if (bTime !== aTime) {
        return bTime - aTime;
      }
      return a.summary.id.localeCompare(b.summary.id);
    });

    return sorted;
  }, [
    conversations,
    customEntries,
    includeActiveSessions,
    includeRecentHistory,
    activeSessionsMap,
    endedSessionsMap,
    getStoreActivityState,
    isStoreSessionActive,
    visibleStreamingSessionEntries,
    summaries,
    taskPresentationBySessionId,
    isRemoteWorkspaceContext,
  ]);
  const visibleDisplaySummaries = React.useMemo(
    () =>
      oneChatPerTask(displaySummaries.filter(entry => {
        if (
          !matchesRecentChatScope(entry.summary, employeeScope) ||
          !matchesParticipants(entry.summary) ||
          !matchesRecentChatFilters(
            entry.summary,
            entry.isActive,
            taskFilterMetadata[entry.summary.id],
            filters,
            getLastMessageActivityMs(
              entry.summary,
              entry.activeEntry,
              conversations[entry.summary.id]
            )
          )
        )
          return false;
        if (
          !includeTaskConversations &&
          isTaskLinkedConversation(entry.summary, conversations[entry.summary.id])
        ) {
          return false;
        }
        const title = resolveRowTitle(entry.summary);
        if (title) {
          return true;
        }
        if (!entry.isActive || entry.isSynthetic) {
          return false;
        }
        const previewParts = resolveRecentConversationPreviewParts(
          entry.summary,
          conversations[entry.summary.id]
        );
        const previewText = collapseDisplayText(
          previewParts.latestMessage ?? previewParts.fallbackText ?? previewParts.firstMessage ?? ''
        );
        return Boolean(previewText);
      }), taskPresentationBySessionId),
    [
      conversations,
      taskPresentationBySessionId,
      displaySummaries,
      matchesParticipants,
      includeTaskConversations,
      employeeScope,
      taskFilterMetadata,
      filters,
    ]
  );
  const stars = useChatStars((isRemoteWorkspaceContext || isMobileNativeRuntimeView()) && remoteWorkspaceAuthReady, summaries, {
    deviceId: effectiveRemoteDeviceId,
    employeeId: selectedEmployeeScope.employeeId,
  });
  const starRefFor = (summary: P1ChatConversationSummary) =>
    resolveChatStarRef(summary, { deviceId: effectiveRemoteDeviceId }, stars.choices);
  const starredSummaries = React.useMemo(() => {
    if (!stars.ready) return [];
    const entries = [
      ...stars.hydrated,
      ...displaySummaries.map(entry => entry.summary),
      ...(defaultSummaries ?? []),
    ];
    const unique = new Map<string, P1ChatConversationSummary>();
    for (const summary of entries) {
      if (
        !matchesRecentChatScope(summary, employeeScope) ||
        !matchesParticipants(summary) ||
        (!includeTaskConversations &&
          isTaskLinkedConversation(summary, conversations[summary.id])) ||
        !matchesRecentChatFilters(
          summary,
          isSummaryActive(summary),
          taskFilterMetadata[summary.id],
          filters,
          getLastMessageActivityMs(summary, undefined, conversations[summary.id])
        )
      )
        continue;
      const ref = resolveChatStarRef(summary, { deviceId: effectiveRemoteDeviceId }, stars.choices);
      // One entry per chat, even when an older client saved its star under another device.
      if (ref && !isDeviceOncall(summary.id) && isChatStarred(summary, ref, stars.choices) && !unique.has(chatStarChatKey(ref)))
        unique.set(chatStarChatKey(ref), summary);
    }
    const rank = (summary: P1ChatConversationSummary) => {
      const ref = resolveChatStarRef(summary, { deviceId: effectiveRemoteDeviceId }, stars.choices);
      return ref ? findChatStarChoice(ref, stars.choices)?.changedAt ?? 0 : 0;
    };
    return Array.from(unique.values()).sort((left, right) => rank(right) - rank(left));
  }, [
    displaySummaries,
    matchesParticipants,
    stars.ready,
    defaultSummaries,
    stars.hydrated,
    stars.choices,
    effectiveRemoteDeviceId,
    employeeScope,
    includeTaskConversations,
    conversations,
    taskFilterMetadata,
    filters,
  ]);
  const renderStar = (
    summary: P1ChatConversationSummary,
    displayTitle: string,
    overlay = false,
    starredSection = false
  ) => {
    const ref = starRefFor(summary);
    if (!isRemoteWorkspaceContext || !ref) return null;
    if (isDeviceOncall(summary.id)) return <Star aria-label="Always starred" className="mx-3 h-4 w-4 fill-amber-500 text-amber-500" />;
    const starred = stars.ready && isChatStarred(summary, ref, stars.choices);
    // The Starred section's star is a real toggle: clicking the card opens the
    // chat, and clicking its star unstars it (same state as the row and header).
    return (
      <ChatStarButton
        title={displayTitle}
        overlay={overlay}
        compact={starredSection && !overlay}
        starred={starred}
        disabled={!stars.ready || stars.pending.includes(chatStarIdentity(ref))}
        onToggle={() => {
          void stars.setStarred(ref, !starred);
        }}
      />
    );
  };
  const receiptChats = React.useMemo(() => {
    if (!isRemoteWorkspaceContext || !remoteWorkspaceAuthReady) return [];
    return visibleDisplaySummaries.flatMap(({ summary }) => {
      const context = summary.sessionContext as Record<string, unknown> | undefined;
      const deviceId =
        (typeof context?.deviceId === 'string' && context.deviceId.trim()) ||
        effectiveRemoteDeviceId;
      if (!deviceId || !summary.employeeId?.trim()) return [];
      return [
        {
          sessionId: summary.id,
          employeeId: summary.employeeId,
          title: summary.title,
          participants: [],
          deviceId,
        } satisfies MiniChatDescriptor,
      ];
    });
  }, [
    visibleDisplaySummaries,
    isRemoteWorkspaceContext,
    remoteWorkspaceAuthReady,
    effectiveRemoteDeviceId,
  ]);
  const receiptScopeKey = receiptChats
    .map(chat => {
      const entry = visibleDisplaySummaries.find(item => item.summary.id === chat.sessionId);
      return `${viewedUpdateScopeKey(chat)}:${entry?.summary.lastActivity ?? ''}`;
    })
    .join('|');
  const receiptChatsRef = React.useRef(receiptChats);
  receiptChatsRef.current = receiptChats;
  React.useEffect(() => {
    if (!receiptScopeKey) return;
    let cancelled = false;
    const refreshReceipts = async () => {
      const chats = receiptChatsRef.current;
      for (let index = 0; index < chats.length && !cancelled; index += 4) {
        await Promise.allSettled(
          chats.slice(index, index + 4).map(chat => refreshViewedUpdate(chat))
        );
      }
    };
    void refreshReceipts();
    const onFocus = () => void refreshReceipts();
    const onAttention = (event: Event) => {
      const data = (event as CustomEvent)?.detail?.data;
      const chat = findChatMatchingAttention(receiptChatsRef.current, data);
      if (chat) void refreshViewedUpdate(chat).catch(() => undefined);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void refreshReceipts();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('aglit:task-notification', onAttention);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('aglit:task-notification', onAttention);
    };
  }, [receiptScopeKey, refreshViewedUpdate, viewedUpdateEpoch]);
  const receiptChatBySessionId = React.useMemo(
    () => new Map(receiptChats.map(chat => [chat.sessionId, chat])),
    [receiptChats]
  );
  const isUnreadConversation = React.useCallback(
    (sessionId: string) => {
      const chat = receiptChatBySessionId.get(sessionId);
      const receipt = chat && viewedUpdates[viewedUpdateScopeKey(chat)];
      return Boolean(receipt?.latestRevision && !receipt.viewed);
    },
    [receiptChatBySessionId, viewedUpdates]
  );
  const previewFrameSrcBySessionId = React.useMemo(() => {
    const result = new Map<string, string>();

    for (const entry of displaySummaries) {
      const summaryContext =
        entry.summary.sessionContext && typeof entry.summary.sessionContext === 'object'
          ? (entry.summary.sessionContext as Record<string, unknown>)
          : undefined;
      const rawSummaryPreviewFramePath = pickNonEmptyString(summaryContext?.recentPreviewFramePath);
      const summaryPreviewFramePath = isRenderablePreviewFramePath(rawSummaryPreviewFramePath)
        ? rawSummaryPreviewFramePath
        : undefined;
      const activeConversation = conversations[entry.summary.id];
      const activePreviewFramePath = resolvePreviewFramePathFromToolExecutions(
        activeConversation?.toolExecutions
      );
      const coverImageAssetUri = pickNonEmptyString(summaryContext?.coverImageAssetUri);
      const previewFramePath = coverImageAssetUri ?? activePreviewFramePath ?? summaryPreviewFramePath;
      if (!previewFramePath) {
        continue;
      }

      const previewSessionId =
        previewFramePath === summaryPreviewFramePath &&
        summaryContext?.nativeSelected === true &&
        typeof summaryContext.nativeSourceSessionId === 'string'
          ? summaryContext.nativeSourceSessionId
          : entry.summary.id;
      const resolvedSrc =
        resolveSessionAssetSrc([previewFramePath], {
          hostFileContext: {
            employeeId: activeConversation?.employeeId ?? entry.summary.employeeId,
            sessionId: previewSessionId,
            deviceId:
              typeof summaryContext?.deviceId === 'string'
                ? summaryContext.deviceId
                : effectiveRemoteDeviceId,
          },
        }) ?? previewFramePath;
      result.set(entry.summary.id, resolvedSrc);
    }

    return result;
  }, [conversations, displaySummaries, effectiveRemoteDeviceId]);
  const resolveRenderablePreviewFrameSrc = React.useCallback(
    (sessionId: string) => previewFrameSrcBySessionId.get(sessionId),
    [previewFrameSrcBySessionId]
  );

  const handleLoadMoreHistory = React.useCallback(async (userScrolled = false) => {
    if (!includeRecentHistory) {
      return;
    }

    if (!hasMore) {
      return;
    }

    if (loading || !remoteWorkspaceAuthReady || historyFetchInFlightRef.current || isLoadingMoreHistory) {
      return;
    }

    const nextOffset = nextHistoryOffset;
    if (!Number.isFinite(nextOffset) || nextOffset <= 0) {
      return;
    }
    const pageKey = JSON.stringify([
      remoteAccountLabel,
      recentConversationsIdentityKey,
      nextOffset,
    ]);
    // Automatic fill must not loop on a failed or non-advancing page. A later
    // user scroll may retry that page without discarding already loaded chats.
    if (!userScrolled && lastHistoryPageAttemptRef.current === pageKey) return;
    lastHistoryPageAttemptRef.current = pageKey;

    setIsLoadingMoreHistory(true);
    try {
      await fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, nextOffset);
    } finally {
      setIsLoadingMoreHistory(false);
    }
  }, [
    fetchSummaries,
    hasMore,
    includeRecentHistory,
    isLoadingMoreHistory,
    loading,
    remoteWorkspaceAuthReady,
    nextHistoryOffset,
    recentConversationsIdentityKey,
    remoteAccountLabel,
  ]);

  const conversationListRef = useRecentConversationsScroll(
    includeRecentHistory && !showSearchResults && hasMore && !loading &&
      !isLoadingMoreHistory && remoteWorkspaceAuthReady,
    handleLoadMoreHistory,
    nextHistoryOffset
  );
  /*
  const pendingApprovals = React.useMemo<PendingApprovalRow[]>(() => {
    const rows: PendingApprovalRow[] = [];
    runningSessionEntries.forEach(([sessionId, entry]) => {
      const paused = normalizePausedAction(entry.pausedAction);
      if (!paused || paused.status !== 'pending') {
        return;
      }
      rows.push({
        sessionId,
        employeeId: entry.employeeId || paused.employeeId || 'unknown-agent',
        agentName: entry.agentName || entry.employeeId || paused.employeeId || 'Agent',
        pausedAction: paused,
      });
    });
    return rows.sort((a, b) => {
      const aTime = a.pausedAction.createdAt?.getTime?.() ?? 0;
      const bTime = b.pausedAction.createdAt?.getTime?.() ?? 0;
      return bTime - aTime;
    });
  }, [runningSessionEntries]);

  const hasPendingApprovals = pendingApprovals.length > 0;
  const hasActiveSessions = runningSessionEntries.length > 0;

  React.useEffect(() => {
    setApprovalPage(0);
  }, [pendingApprovals.length]);

  const handleStopAllSessions = React.useCallback(async () => {
    const entries = streamingSessionEntries.filter(([, session]) => isSessionEntryActive(session));
    if (entries.length === 0) {
      setShowStopConfirm(false);
      return;
    }

    setIsStoppingAll(true);
    try {
      const results = await Promise.allSettled(
        entries.map(async ([sessionId, session]) => {
          await cancelProviderSession(sessionId, session?.employeeId);
        })
      );

      const rejected = results.filter(result => result.status === 'rejected');
      if (rejected.length > 0) {
        console.error('Failed to stop some sessions:', rejected);
        showError('Failed to stop some sessions. Check logs and try again.');
      } else {
        showSuccess('All sessions stopped successfully.');
      }

      if (includeRecentHistory) {
        await fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true });
      }
    } catch (error) {
      console.error('Failed to stop all sessions:', error);
      showError('Stopping sessions failed. Check logs and try again.');
    } finally {
      setIsStoppingAll(false);
      setShowStopConfirm(false);
    }
  }, [
    cancelProviderSession,
    fetchSummaries,
    includeRecentHistory,
    showError,
    showSuccess,
    streamingSessionEntries,
  ]);
  */

  // Search functionality
  const runConversationSearch = React.useCallback(
    async (queryInput: string) => {
      const generation = ++searchGenerationRef.current;
      const identity = recentConversationsIdentityKey;
      const isCurrent = () =>
        generation === searchGenerationRef.current && identity === searchIdentityRef.current;
      const query = queryInput.trim();
      if (!query) {
        setSearchResults([]);
        setShowSearchResults(false);
        setIsSearching(false);
        return;
      }

      setIsSearching(true);
      try {
        const result = await executeTool({
          toolName: 'p1_chat',
          ...(employeeScope.employeeId ? { employeeId: employeeScope.employeeId } : {}),
          ...(employeeScope.deviceId ? { deviceId: employeeScope.deviceId } : {}),
          args: { action: 'search', query },
          x_aglit_ai_tool_reason: 'Search conversations from Console',
        });

        if (!isCurrent()) return;
        setSearchResultScope({ identity, query });
        if (result?.success && result.data?.results) {
          setSearchResults(result.data.results as unknown as ConversationSearchResult[]);
          setShowSearchResults(true);
        } else {
          setSearchResults([]);
          setShowSearchResults(true);
        }
      } catch {
        if (!isCurrent()) return;
        setSearchResultScope({ identity, query });
        setSearchResults([]);
        setShowSearchResults(true);
      } finally {
        if (isCurrent()) setIsSearching(false);
      }
    },
    [employeeScope, recentConversationsIdentityKey]
  );

  React.useEffect(() => {
    if (searchQuery.trim()) void runConversationSearch(searchQuery);
  }, [recentConversationsIdentityKey]);

  const searchSummaryFor = (result: ConversationSearchResult): P1ChatConversationSummary =>
    summaries.find(
      summary => summary.id === result.sessionId && matchesRecentChatScope(summary, employeeScope)
    ) ??
    displaySummaries.find(
      entry =>
        entry.summary.id === result.sessionId &&
        matchesRecentChatScope(entry.summary, employeeScope)
    )?.summary ?? {
      id: result.sessionId,
      employeeId: result.employeeId,
      agentName: result.agentName || result.employeeId,
      title: result.title,
      preview: result.snippet,
      lastActivity: new Date(result.lastActivity).toISOString(),
      status: 'completed',
      messageCount: 0,
      toolExecutionCount: 0,
      hasErrors: false,
      sessionContext: {
        ...(result.ticketId ? { ticketId: result.ticketId } : {}),
        deviceId: employeeScope.deviceId ??
          (isRemoteWorkspaceContext ? effectiveRemoteDeviceId ?? undefined : undefined),
      },
    };
  const scopedDeviceSearchResults =
    searchResultScope?.identity === recentConversationsIdentityKey &&
    searchResultScope.query === searchQuery.trim() ? searchResults : [];
  const searchTicketIdFor = (result: ConversationSearchResult, summary = searchSummaryFor(result)) =>
    taskPresentationBySessionId[result.sessionId]?.ticketLabel?.trim() ||
    ticketLabelFromSession(summary.sessionContext) ||
    result.ticketId?.trim();
  const normalizedSearchQuery = searchQuery.trim().toLowerCase();
  const exactSearchTicketMatch = (ticketId?: string) =>
    Number(ticketId?.toLowerCase() === normalizedSearchQuery);
  const filteredSearchResults =
    normalizedSearchQuery
      ? oneChatPerTask([
          ...new Map(
            [
              ...displaySummaries
                .filter(
                  entry =>
                    matchesRecentChatScope(entry.summary, employeeScope) &&
                    matchesRecentChatSearch(entry.summary, searchQuery, taskPresentationBySessionId[entry.summary.id]?.ticketLabel)
                )
                .map(entry => ({
                  sessionId: entry.summary.id,
                  employeeId: entry.summary.employeeId,
                  agentName: entry.summary.agentName,
                  ticketId: taskPresentationBySessionId[entry.summary.id]?.ticketLabel ||
                    ticketLabelFromSession(entry.summary.sessionContext) || undefined,
                  title: entry.summary.title,
                  snippet: entry.summary.preview || '',
                  lastActivity: new Date(
                    getLastMessageActivityMs(
                      entry.summary,
                      entry.activeEntry,
                      conversations[entry.summary.id]
                    )
                  ),
                  score: 0,
                })),
              ...scopedDeviceSearchResults,
            ].map(result => [result.sessionId, result])
          ).values(),
        ].flatMap(result => {
          const summary = searchSummaryFor(result);
          // Search returns no run status. A filtered status needs an authorized summary.
          if (
            filters.status !== 'all' &&
            !displaySummaries.some(
              entry =>
                entry.summary.id === result.sessionId &&
                matchesRecentChatScope(entry.summary, employeeScope)
            )
          )
            return [];
          return (
            matchesRecentChatScope(summary, employeeScope) &&
            matchesParticipants(summary) &&
            (includeTaskConversations ||
              !isTaskLinkedConversation(summary, conversations[summary.id])) &&
            matchesRecentChatFilters(
              summary,
              isSummaryActive(summary),
              taskFilterMetadata[summary.id],
              filters,
              getLastMessageActivityMs(summary, undefined, conversations[summary.id])
            )
          )
            ? [{ result, summary, ticketId: searchTicketIdFor(result, summary) }]
            : [];
        }), taskPresentationBySessionId)
          .sort((left, right) => exactSearchTicketMatch(right.ticketId) - exactSearchTicketMatch(left.ticketId))
      : [];

  const handleSearchChange = React.useCallback(
    (query: string) => {
      ++searchGenerationRef.current;
      setSearchQuery(query);

      // Clear previous debounce
      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
      }

      if (!query.trim()) {
        setSearchResults([]);
        setShowSearchResults(false);
        setIsSearching(false);
        return;
      }

      // Chats already loaded here match on the first keystroke; the device
      // search fills in older chats shortly after.
      setShowSearchResults(true);
      setIsSearching(true);
      searchDebounceRef.current = setTimeout(() => {
        void runConversationSearch(query);
      }, 150);
    },
    [runConversationSearch]
  );

  const clearSearch = React.useCallback(() => {
    ++searchGenerationRef.current;
    setSearchQuery('');
    setSearchResults([]);
    setShowSearchResults(false);
    setIsSearching(false);
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
    }
  }, []);

  // Cleanup debounce on unmount
  React.useEffect(() => {
    return () => {
      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
      }
    };
  }, []);

  React.useEffect(() => {
    const handleConversationSearchEvent = (event: Event) => {
      const detail = (event as CustomEvent<ConversationSearchDeepLinkEventDetail>).detail;
      const query = typeof detail?.query === 'string' ? detail.query.trim() : '';
      takePendingConversationSearch();
      if (!query) {
        // The header search bar was cleared.
        clearSearch();
        return;
      }
      setSearchQuery(query);
      setShowSearchResults(true);
      if (searchDebounceRef.current) {
        clearTimeout(searchDebounceRef.current);
        searchDebounceRef.current = null;
      }
      void runConversationSearch(query);
    };

    // A query typed in the header search bar before this panel opened.
    const pendingQuery = takePendingConversationSearch()?.trim();
    if (pendingQuery) {
      setSearchQuery(pendingQuery);
      setShowSearchResults(true);
      void runConversationSearch(pendingQuery);
    }
    window.addEventListener('aglit:conversation-search', handleConversationSearchEvent);
    return () => {
      window.removeEventListener('aglit:conversation-search', handleConversationSearchEvent);
    };
  }, [clearSearch, runConversationSearch]);

  const handleSearchResultClick = React.useCallback(
    (result: ConversationSearchResult) => {
      // Convert search result to P1ChatConversationSummary format
      const translatedTitle =
        resolveConversationDisplayTitle({
          title: result.title,
          fallback: extractTaskTitleFromMessage(result.snippet),
        }).title || sanitizeTitle(result.title, t('common.sessionHistory.session'));
      const summary: P1ChatConversationSummary = {
        ...searchSummaryFor(result),
        id: result.sessionId,
        employeeId: result.employeeId,
        agentName: result.agentName || result.employeeId,
        title: translatedTitle,
        lastActivity:
          typeof result.lastActivity === 'string'
            ? result.lastActivity
            : new Date(result.lastActivity).toISOString(),
        messageCount: 0,
        toolExecutionCount: 0,
        hasErrors: false,
        preview: stripPastedTags(result.snippet.replace(/<\/?mark>/g, '')), // Strip HTML and pasted tags
        status: 'completed',
      };

      const context: RecentConversationContext = {
        isActive: false,
        isSynthetic: false,
        source: 'history',
      };

      if (onConversationClick) {
        onConversationClick(summary, context);
      }

      // Clear search after selection
      clearSearch();
    },
    [clearSearch, onConversationClick, summaries, employeeScope]
  );

  const handleConversationClick = React.useCallback(
    (item: P1ChatConversationSummary, context: RecentConversationContext) => {
      const receiptChat = receiptChatBySessionId.get(item.id);
      if (receiptChat) void useWebChatDockStore.getState().viewChatUpdate(receiptChat);
      if (onConversationClick) {
        onConversationClick(item, context);
      }
    },
    [onConversationClick, receiptChatBySessionId]
  );
  const handleConversationLinkClick = React.useCallback(
    (
      event: React.MouseEvent<HTMLAnchorElement | HTMLButtonElement>,
      item: P1ChatConversationSummary,
      context: RecentConversationContext
    ) => {
      if (context.disabled) {
        event.preventDefault();
        return;
      }
      const isAnchor = event.currentTarget.tagName.toLowerCase() === 'a';
      if (
        isAnchor &&
        (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.button !== 0)
      ) {
        return;
      }
      event.preventDefault();
      handleConversationClick(item, context);
    },
    [handleConversationClick]
  );

  const starredContext = (summary: P1ChatConversationSummary): RecentConversationContext => {
    const ref = starRefFor(summary);
    const entry =
      ref &&
      displaySummaries.find(candidate => {
        const candidateRef = starRefFor(candidate.summary);
        return candidateRef && chatStarChatKey(candidateRef) === chatStarChatKey(ref);
      });
    return entry ?? { isActive: isSummaryActive(summary), isSynthetic: false, source: 'history' };
  };

  const oncallCard = onAskOncall ? (
    <button type="button" onClick={onAskOncall} disabled={askingOncall} aria-busy={askingOncall}
      aria-label="Ask Oncall" title="Ask Oncall" className={`group flex shrink-0 flex-col items-center rounded-lg focus-visible:ring-2 focus-visible:ring-blue-500 ${compact ? 'w-full' : pickerLayout ? 'w-[76px]' : 'w-[98.42px]'}`}>
      <span className={`relative grid place-items-center bg-blue-50 text-blue-700 group-hover:bg-blue-100 ${compact || pickerLayout ? 'h-11 w-11 rounded-full' : 'h-[74.48px] w-full rounded-[10px]'}`}>
        <Bot className="h-6 w-6" aria-hidden="true" />
        <Star className="absolute right-0 top-0 h-4 w-4 fill-amber-400 text-amber-500" aria-hidden="true" />
      </span>
      <span className="mt-1 text-center text-xs font-medium">{askingOncall ? 'Opening…' : 'Ask Oncall'}</span>
    </button>
  ) : null;

  if (compact) {
    return (
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden px-1 pb-2">
        <div ref={conversationListRef} tabIndex={0} aria-label="Recent chat history" className="min-h-0 flex-1 overflow-y-auto">
          {isRemoteWorkspaceContext ? (
            <section aria-label="Starred chats" className="mb-2 border-b border-white/10 pb-2">
              {oncallCard}
              {starredSummaries.map(summary => {
                const context = starredContext(summary);
                const displayTitle = resolveRowTitle(summary) || 'Chat';
                const href = getConversationHref?.(summary, context);
                return (
                  <div
                    key={chatStarIdentity(starRefFor(summary)!)}
                    className="flex flex-col items-center"
                  >
                    {React.createElement(
                      href ? 'a' : 'button',
                      {
                        ...(href ? { href } : { type: 'button' as const }),
                        onClick: (event: React.MouseEvent<HTMLAnchorElement | HTMLButtonElement>) =>
                          handleConversationLinkClick(event, summary, context),
                        title: displayTitle,
                        'aria-label': displayTitle,
                        className:
                          'flex h-11 w-11 items-center justify-center rounded-xl text-slate-300 hover:bg-slate-900/50 focus-visible:ring-2 focus-visible:ring-blue-500',
                      },
                      <MessageCircle size={16} />
                    )}
                    {renderStar(summary, displayTitle, false, true)}
                  </div>
                );
              })}
              {stars.error ? (
                <button
                  type="button"
                  aria-label={stars.error + ' Retry'}
                  title={stars.error}
                  onClick={() => {
                    void stars.refresh(true);
                  }}
                  className="h-11 w-11 text-rose-400"
                >
                  <AlertTriangle size={16} />
                </button>
              ) : null}
            </section>
          ) : null}
          {loading && visibleDisplaySummaries.length === 0 ? (
            <ConversationListSkeleton />
          ) : recentHistoryError && visibleDisplaySummaries.length === 0 ? (
            <button
              type="button"
              aria-label={`${recentHistoryError} Retry`}
              title={`${recentHistoryError} Retry`}
              className="flex h-9 w-full items-center justify-center text-slate-500"
              onClick={() => { void fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true, retryDeniedTargets: true }); }}
            >
              <AlertTriangle size={14} />
            </button>
          ) : visibleDisplaySummaries.length === 0 ? (
            <div className="flex justify-center py-2">
              <div
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/10 bg-slate-900/60 text-slate-500"
                title={resolvedEmptyStateMessage}
              >
                <MessageCircle size={14} />
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <VirtualList items={visibleDisplaySummaries} estimatedHeight={52} gap={6}
                itemKey={entry => JSON.stringify([entry.summary.sessionContext?.deviceId, entry.summary.employeeId, entry.summary.id])}>
              {entry => {
                const {
                  summary,
                  isActive,
                  isSynthetic,
                  activeEntry,
                  source,
                  customTag,
                  metadata,
                  disabled,
                } = entry;
                const context: RecentConversationContext = {
                  isActive,
                  isSynthetic,
                  activeEntry,
                  source,
                  customTag,
                  metadata,
                  disabled,
                };
                const channelType = resolveConversationChannel(
                  summary.sessionContext as SessionContext | undefined,
                  activeEntry
                );
                const defaultIcon = renderChannelIcon(channelType, 'text-slate-400');
                const displayTitle =
                  resolveRowTitle(summary) ||
                  (isActive ? sanitizeTitle(summary.agentName, 'Active chat') : '');
                const attentionLabel = conversationAttentionLabel(summary, activeEntry);
                const previewFrameSrc = resolveRenderablePreviewFrameSrc(summary.id);
                const sessionConversation = conversations[summary.id];
                const previewParts = resolveRecentConversationPreviewParts(
                  summary,
                  sessionConversation
                );
                const assistantPreviewText =
                  previewParts.latestMessage ?? previewParts.fallbackText;
                const isHighlightedConversation =
                  isConversationHighlighted?.(summary, context) === true;
                const isSelectedConversation =
                  selectedConversationId === summary.id || isHighlightedConversation;
                const isOpenInDock = dockChats.some(chat => chat.sessionId === summary.id);
                const isUnread = isUnreadConversation(summary.id);
                const tooltipParts = [displayTitle, attentionLabel].filter(Boolean);
                if (assistantPreviewText) {
                  tooltipParts.push(stripPastedTags(assistantPreviewText));
                }
                const tooltip = tooltipParts.join('\n');
                const conversationHref = disabled
                  ? undefined
                  : getConversationHref?.(summary, context);

                return (
                  <div key={JSON.stringify([summary.sessionContext?.deviceId, summary.employeeId, summary.id])} className="flex flex-col items-center">
                    {React.createElement(
                      conversationHref ? 'a' : 'button',
                      {
                        'data-testid': 'recent-conversation-row',
                        'data-focused-conversation': isHighlightedConversation ? 'true' : undefined,
                        'data-open-in-dock': isOpenInDock ? 'true' : undefined,
                        'data-unread': isUnread ? 'true' : undefined,
                        ...(conversationHref
                          ? { href: conversationHref }
                          : { type: 'button' as const, disabled }),
                        onClick: (event: React.MouseEvent<HTMLAnchorElement | HTMLButtonElement>) =>
                          handleConversationLinkClick(event, summary, context),
                        className: `group flex w-full justify-center rounded-xl p-0.5 no-underline transition-all hover:bg-slate-900/50 ${
                          isSelectedConversation
                            ? 'bg-cyan-400/10 shadow-[0_0_18px_rgba(34,211,238,0.18)] ring-1 ring-cyan-300/25'
                            : ''
                        } ${
                          isOpenInDock
                            ? 'hover:ring-1 hover:ring-black/40 hover:shadow-[0_0_10px_rgba(0,0,0,0.28)]'
                            : ''
                        } ${disabled ? 'cursor-not-allowed opacity-60 hover:bg-transparent' : ''}`,
                        title: tooltip,
                        'aria-label': isUnread ? `Unread, ${displayTitle}` : displayTitle,
                      },
                      <>
                        <div
                          className={`relative h-9 w-9 overflow-hidden rounded-xl border bg-slate-900/70 shadow-[0_4px_14px_rgba(15,23,42,0.3)] ${
                            isSelectedConversation
                              ? 'border-cyan-300/45 shadow-[0_0_16px_rgba(34,211,238,0.24)]'
                              : 'border-white/10'
                          }`}
                        >
                          {previewFrameSrc ? (
                            <SecureImage
                              src={previewFrameSrc}
                              alt={t('common.sessionHistory.previewAlt', { title: displayTitle })}
                              className="h-full w-full object-cover object-center"
                              loading="lazy"
                              decoding="async"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center bg-[radial-gradient(circle_at_top,rgba(51,65,85,0.8),rgba(15,23,42,0.98))]">
                              {customTag === 'tool-test' ? (
                                <FlaskConical size={13} className="text-sky-300" />
                              ) : customTag === 'delegation-child' ||
                                customTag === 'delegation-parent' ? (
                                <GitBranch size={13} className="text-blue-300" />
                              ) : (
                                defaultIcon
                              )}
                            </div>
                          )}
                          {attentionLabel ? (
                            <span
                              className="absolute left-0 top-0 rounded-full bg-slate-950/95 p-0.5"
                              title={attentionLabel}
                            >
                              <AlertTriangle size={13} className="text-amber-300" aria-label={attentionLabel} />
                            </span>
                          ) : null}
                          {isActive ? (
                            <ActiveChatIndicator
                              compact
                              className="absolute bottom-0.5 right-0.5 rounded-full border border-slate-950/80 bg-slate-950/90 px-0.5 py-0.5 shadow-[0_0_8px_rgba(74,222,128,0.6)]"
                            />
                          ) : null}
                        </div>
                      </>
                    )}
                    {renderStar(summary, displayTitle)}
                  </div>
                );
              }}
              </VirtualList>
              {isLoadingMoreHistory ? (
                <div className="flex justify-center py-1">
                  <div className="h-3.5 w-3.5 rounded-full border border-slate-500 border-t-transparent animate-spin" />
                </div>
              ) : null}
            </div>
          )}
        </div>

        {visibleDisplaySummaries.length > 0 ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-10 bg-gradient-to-t from-slate-950 via-slate-950/72 to-transparent" />
        ) : null}
      </div>
    );
  }

  const scopedTaskMetadata = displaySummaries
    .filter(entry => matchesRecentChatScope(entry.summary, employeeScope))
    .map(entry => taskFilterMetadata[entry.summary.id])
    .filter((metadata): metadata is RecentChatTaskMetadata => Boolean(metadata));
  const tagOptions = [
    ...new Set(scopedTaskMetadata.flatMap(metadata => metadata.tags ?? [])),
  ].sort();
  const hasFilters = JSON.stringify(filters) !== JSON.stringify(DEFAULT_RECENT_CHAT_FILTERS);
  const filterButton = (
    <button
      ref={filterButtonRef}
      type="button"
      aria-label="Filter chats"
      aria-haspopup="dialog"
      aria-expanded={filtersOpen}
      aria-pressed={hasFilters}
      onClick={() => setFiltersOpen(open => !open)}
      className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900/20 ${hasFilters ? 'bg-neutral-950 text-white' : 'text-neutral-700 hover:bg-neutral-100'}`}
    >
      <Filter size={16} aria-hidden="true" />
    </button>
  );
  const filterControls = (
    <div className="flex-none px-3">
      <AnchoredMenu
        isOpen={filtersOpen}
        onClose={closeFilterMenu}
        anchorRef={filterButtonRef}
        title="Chat filters"
        hideHeader={false}
        widthClassName="w-[320px]"
        bodyClassName="p-3"
        mobilePresentation="popover"
        zIndex={100221}
      >
        <div
          role="dialog"
          aria-label="Chat filters"
          className="flex max-h-[65vh] flex-col gap-3 overflow-y-auto text-sm"
        >
          <label>
            Employee{' '}
            <select
              autoFocus
              aria-label="Filter chats by employee"
              value={filters.employee}
              onChange={event =>
                updateFilters({
                  employee: event.target.value as RecentChatFilters['employee'],
                })
              }
              className="ml-2 h-9 rounded-lg border border-neutral-200 px-2"
            >
              <option value="all">All employees</option>
              <option value="selected">Selected employee</option>
            </select>
          </label>
          <label>
            Participants{' '}
            <select
              aria-label="Filter chats by participants"
              value={filters.participants}
              onChange={event =>
                updateFilters({
                  participants: event.target.value as RecentChatFilters['participants'],
                })
              }
              className="ml-2 h-9 rounded-lg border border-neutral-200 px-2"
            >
              <option value="me">Me</option>
              <option value="anyone">Anyone</option>
            </select>
          </label>
          <label>
            Status{' '}
            <select
              aria-label="Filter chats by status"
              value={filters.status}
              onChange={event =>
                updateFilters({
                  status: event.target.value as RecentChatFilters['status'],
                })
              }
              className="ml-2 h-9 rounded-lg border border-neutral-200 px-2"
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="completed">Completed</option>
            </select>
          </label>
          <label>
            Tag{' '}
            <select
              aria-label="Filter chats by tag"
              value={filters.tag}
              onChange={event => updateFilters({ tag: event.target.value })}
              className="ml-2 h-9 rounded-lg border border-neutral-200 px-2"
            >
              <option value="all">All tags</option>
              {tagOptions.map(tag => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </label>
          <label>
            Activity from{' '}
            <input
              type="date"
              aria-label="Filter chats after date"
              value={filters.after}
              onChange={event => updateFilters({ after: event.target.value })}
              className="h-9 max-w-full rounded-lg border border-neutral-200 px-2"
            />
          </label>
          <label>
            Activity through{' '}
            <input
              type="date"
              aria-label="Filter chats before date"
              value={filters.before}
              onChange={event => updateFilters({ before: event.target.value })}
              className="h-9 max-w-full rounded-lg border border-neutral-200 px-2"
            />
          </label>
          <button
            type="button"
            onClick={() => {
              updateFilters(DEFAULT_RECENT_CHAT_FILTERS);
              clearSearch();
            }}
            className="rounded-lg border border-neutral-200 px-3 py-2 text-sm font-medium"
          >
            Clear filters
          </button>
          <button
            type="button"
            onClick={closeFilterMenu}
            className="rounded-lg bg-neutral-950 px-3 py-2 text-sm font-medium text-white"
          >
            Done
          </button>
        </div>
      </AnchoredMenu>
      {hasFilters && !loading && visibleDisplaySummaries.length === 0 && !showSearchResults ? (
        <p role="status" className="mt-2 text-xs text-neutral-500">
          No chats match these filters.
        </p>
      ) : null}
    </div>
  );

  return (
    <div
      className={`relative flex min-h-0 flex-col overflow-hidden bg-white text-neutral-950 ${
        hideHeader ? 'flex-1' : 'flex-1 rounded-b-[18px]'
      }`}
    >
      {!hideHeader && (
        <div className="relative px-3 py-2 pb-1 flex-shrink-0 min-h-[44px] flex items-center justify-end">
          <div className="text-xs font-semibold text-slate-400 mr-auto">{resolvedTitle}</div>
          {/*
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShowStopConfirm(true)}
              disabled={!hasActiveSessions}
              aria-label={t('chat.stopAllSessions')}
              title={t('chat.stopAllSessions')}
              className={`group relative flex h-7 w-7 items-center justify-center transition transform ${
                hasActiveSessions
                  ? 'text-rose-200 hover:text-rose-50 hover:scale-110'
                  : 'text-slate-500 cursor-not-allowed'
              }`}
            >
              {hasActiveSessions && (
                <span className="absolute inset-0 rounded-full bg-rose-500/20 blur-sm opacity-75 group-hover:bg-rose-400/30" />
              )}
              <StopCircle size={16} className="relative" />
            </button>
            <button
              type="button"
              onClick={() => {
                setApprovalPage(0);
                setShowApprovalDialog(true);
              }}
              disabled={!hasPendingApprovals}
              aria-label={t('chat.reviewPendingApprovals')}
              title={t('chat.reviewPendingApprovals')}
              className={`relative flex h-7 w-7 items-center justify-center transition-colors ${
                hasPendingApprovals
                  ? 'text-cyan-200 hover:text-cyan-100'
                  : 'text-slate-500 cursor-not-allowed'
              }`}
            >
              <ClipboardCheck size={14} />
              {hasPendingApprovals ? (
                <span className="absolute -top-1 -right-1 rounded-full bg-cyan-400/80 px-[5px] py-[1px] text-[9px] font-semibold text-slate-900">
                  {pendingApprovals.length}
                </span>
              ) : null}
            </button>
          </div>
          */}
        </div>
      )}

      {isRemoteWorkspaceContext ? (
        <section
          className={`flex-none border-b border-neutral-100 px-3 pb-2 pt-2 ${pickerLayout ? 'aglit-chat-picker-stars' : ''}`}
          aria-label="Starred chats"
        >
          <div ref={pickerLayout ? starredPickerScrollRef : undefined} className={`overflow-x-auto overscroll-x-contain ${pickerLayout ? '[scrollbar-width:none]' : ''}`}>
          <div className="flex w-max gap-2 pb-1">
            {oncallCard}
            {starredSummaries.map(summary => {
              const context = starredContext(summary);
              const displayTitle = resolveRowTitle(summary) || 'Chat';
              const ref = starRefFor(summary)!;
              const href = getConversationHref?.(summary, context);
              const previewFrameSrc = resolveRenderablePreviewFrameSrc(summary.id);
              return (
                <div key={chatStarIdentity(ref)} className={`relative shrink-0 ${pickerLayout ? 'w-[76px]' : 'w-[98.42px]'}`}>
                  {React.createElement(
                    href ? 'a' : 'button',
                    {
                      ...(href ? { href } : { type: 'button' as const }),
                      onClick: (event: React.MouseEvent<HTMLAnchorElement | HTMLButtonElement>) =>
                        handleConversationLinkClick(event, summary, context),
                      className: `w-full rounded-[10px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${pickerLayout ? 'flex flex-col items-center' : 'block text-left'}`,
                    },
                    <>
                      {pickerLayout ? <PickerAvatar src={previewFrameSrc} /> : (
                      <div className="h-[74.48px] w-full overflow-hidden rounded-[10px] border border-neutral-200 bg-neutral-100">
                        {previewFrameSrc ? (
                          <EmployeeStreamThumbnail
                            src={previewFrameSrc}
                            className="h-full w-full rounded-[10px]"
                          />
                        ) : (
                          <span className="flex h-full items-center justify-center text-neutral-500">
                            <MessageCircle size={20} />
                          </span>
                        )}
                      </div>
                      )}
                      <span
                        className="mt-1 block max-w-full truncate text-[11px] font-medium text-neutral-950"
                        title={displayTitle}
                      >
                        {displayTitle}
                      </span>
                    </>
                  )}
                  {renderStar(summary, displayTitle, true, true)}
                </div>
              );
            })}
            {starredSummaries.length === 0 && ((stars.loading && !stars.ready) || stars.loadingSummaries) ? (
              <p role="status" className="py-2 text-xs text-neutral-500">Loading starred chats…</p>
            ) : !oncallCard && stars.ready && starredSummaries.length === 0 && !stars.error ? (
              <p className="py-2 text-xs text-neutral-500">Star a chat to keep it here.</p>
            ) : null}
          </div>
          </div>
          {pickerLayout ? <HorizontalScrollbar target={starredPickerScrollRef} label="Scroll starred chats" /> : null}
          {stars.error ? (
            <div role="status" className="flex items-center gap-2 py-1 text-xs text-neutral-500">
              <span>{stars.error}</span>
              <button
                type="button"
                onClick={() => {
                  void stars.refresh(true);
                }}
                className="underline"
              >
                Retry
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* Search Bar */}
      <div className="flex shrink-0 items-center gap-2 px-3 pb-2 pt-3">
        {externalSearch ? (
          <span className="mr-auto text-xs font-semibold text-neutral-500">
            {searchQuery.trim() ? 'Results' : 'Recent'}
          </span>
        ) : (
        <ChatSearchInput
          className="flex-1"
          value={searchQuery}
          onChange={handleSearchChange}
          onClear={clearSearch}
          placeholder={t('chat.searchPlaceholder')}
          searching={isSearching}
          autoFocus={autoFocusSearch}
        />
        )}
        {filterButton}
      </div>

      {filterControls}

      {/* Search Results */}
      {showSearchResults && filteredSearchResults.length > 0 && (
        <div
          className={`min-h-0 overflow-y-auto px-1 pb-2 scrollbar-hide ${
            hideHeader ? 'flex-1' : 'flex-1 pb-3'
          }`}
        >
          <div>
            {filteredSearchResults.map(({ result, ticketId }) => {
              const isUnread = isUnreadConversation(result.sessionId);
              const matchingSummary =
                summaries.find(summary => summary.id === result.sessionId) ??
                visibleDisplaySummaries.find(entry => entry.summary.id === result.sessionId)
                  ?.summary;
              const matchingConversation = conversations[result.sessionId];
              const matchingActiveEntry = activeSessionsMap[result.sessionId];
              // Search can return a loaded chat outside the paginated history summaries.
              // Its live messages must not depend on a matching summary being present.
              const livePreviewParts = resolveRecentConversationPreviewParts(
                matchingSummary,
                matchingConversation
              );
              const searchPreview =
                collapseDisplayText(
                  livePreviewParts.latestMessage || matchingSummary?.preview || ''
                ) || result.snippet;
              const resultDisplayTitle =
                resolveConversationDisplayTitle({
                  title: matchingSummary?.title || result.title,
                  sessionContext: matchingSummary?.sessionContext,
                  taskId: ticketId,
                  fallback: extractTaskTitleFromMessage(result.snippet),
                }).title || t('common.sessionHistory.session');
              const starSummary =
                matchingSummary ??
                ({
                  id: result.sessionId,
                  employeeId: result.employeeId,
                  agentName: result.agentName,
                  title: result.title,
                  sessionContext: matchingConversation?.sessionContext,
                } as P1ChatConversationSummary);
              const attentionLabel = conversationAttentionLabel(starSummary, matchingActiveEntry);
              return (
                <ChatSearchResultRow
                  key={`${result.sessionId}-${result.score}`}
                  title={resultDisplayTitle}
                  taskLabel={ticketId}
                  attentionLabel={attentionLabel}
                  unread={isUnread}
                  onClick={() => handleSearchResultClick(result)}
                  trailing={renderStar(starSummary, resultDisplayTitle)}
                  preview={buildSearchSnippetSegments(searchPreview).map((segment, index) =>
                    segment.highlighted ? (
                      <span key={`highlight-${index}`} className="aglit-search-highlight rounded px-0.5 text-neutral-900">
                        {segment.text}
                      </span>
                    ) : (
                      <React.Fragment key={`text-${index}`}>{segment.text}</React.Fragment>
                    )
                  )}
                />
              );
            })}
          </div>
        </div>
      )}

      {/* No Search Results */}
      {showSearchResults && filteredSearchResults.length === 0 && !isSearching && searchQuery && (
        <div className="flex flex-1 items-center justify-center px-4">
          <div className="text-center text-xs text-neutral-500">
            <Search size={24} className="mx-auto mb-2 opacity-50" />
            <div>{t('chat.noResultsFor', { query: searchQuery })}</div>
          </div>
        </div>
      )}

      {/* Conversations List */}
      {!showSearchResults && (
        <div
          ref={conversationListRef}
          tabIndex={0}
          aria-label="Recent chat history"
          className={`min-h-0 overflow-y-auto px-1 pb-2 ${
            hideHeader ? 'flex-1' : 'flex-1 pb-3'
          }`}
        >
          {recentHistoryError && visibleDisplaySummaries.length > 0 && (
            <div role="alert" className="px-2 py-1 text-xs text-slate-500">
              {recentHistoryError}{' '}
              <button type="button" className="underline underline-offset-2"
                onClick={() => { void fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true, retryDeniedTargets: true }); }}>
                Retry
              </button>
            </div>
          )}
          {loading && visibleDisplaySummaries.length === 0 ? (
            <ConversationListSkeleton label={t('common.status.loading')} />
          ) : recentHistoryError && visibleDisplaySummaries.length === 0 ? (
            <div role="alert" className="py-2 text-center text-xs text-slate-500">
              <p>{recentHistoryError}</p>
              <button
                type="button"
                className="mt-1 underline underline-offset-2"
                onClick={() => { void fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true, retryDeniedTargets: true }); }}
              >
                Retry
              </button>
            </div>
          ) : visibleDisplaySummaries.length === 0 ? (
            <div className="py-2 text-center text-xs text-slate-400">
              {resolvedEmptyStateMessage}
            </div>
          ) : (
            <div className="flex flex-col">
              <VirtualList items={visibleDisplaySummaries} estimatedHeight={pickerLayout ? 64 : 112} renderFirstWindow={pickerLayout}
                itemKey={entry => JSON.stringify([entry.summary.sessionContext?.deviceId, entry.summary.employeeId, entry.summary.id])}>
              {entry => {
                const {
                  summary,
                  isActive,
                  isSynthetic,
                  activeEntry,
                  source,
                  customTag,
                  metadata,
                  disabled,
                } = entry;
                const context: RecentConversationContext = {
                  isActive,
                  isSynthetic,
                  activeEntry,
                  source,
                  customTag,
                  metadata,
                  disabled,
                };
                const displayTitle =
                  resolveRowTitle(summary) ||
                  (isActive ? sanitizeTitle(summary.agentName, 'Active chat') : '');
                const attentionLabel = conversationAttentionLabel(summary, activeEntry);
                const previewFrameSrc = resolveRenderablePreviewFrameSrc(summary.id);
                // The latest message or thought, under the title.
                const previewParts = resolveRecentConversationPreviewParts(
                  summary,
                  conversations[summary.id]
                );
                const assistantPreviewText = collapseDisplayText(
                  stripInvocationPreamble(previewParts.latestMessage ?? previewParts.fallbackText ?? '')
                );
                const previewText = pickerLayout
                  ? [previewParts.latestMessage, previewParts.fallbackText, previewParts.firstMessage]
                      .map(text => collapseDisplayText(stripInvocationPreamble(text ?? '')))
                      .find(text => text && !text.startsWith('You are being invoked via `p1_chat`'))
                  : assistantPreviewText;
                const activityMs = pickerLayout ? getLastMessageActivityMs(summary, activeEntry, conversations[summary.id]) : 0;
                const activityDate = activityMs ? new Date(activityMs) : null;
                const isHighlightedConversation =
                  isConversationHighlighted?.(summary, context) === true;
                const isSelectedConversation =
                  selectedConversationId === summary.id || isHighlightedConversation;
                const isOpenInDock = dockChats.some(chat => chat.sessionId === summary.id);
                const isUnread = isUnreadConversation(summary.id);
                const taskPresentation = taskPresentationBySessionId[summary.id];
                const taskId = resolveSessionTaskId(summary);
                const todoProgress = taskId ? getTaskTodoProgress(summary, conversations[summary.id]) : null;
                const taskCompletionStatus = readTaskCompletionStatus(taskPresentation);
                const status = chatStatusFromLabel(attentionLabel) ?? (pickerLayout ? (
                  taskPresentation?.status === 'ready_for_review' ? 'review' :
                  isActive ? 'running' : taskCompletionStatus === 'completed' ? 'completed' : null
                ) : null);
                const taskLabel =
                  taskPresentation?.ticketLabel?.trim() ||
                  ticketLabelFromSession(summary.sessionContext) ||
                  taskLabelFromConversationTitle(summary.title);
                const conversationHref = disabled
                  ? undefined
                  : getConversationHref?.(summary, context);

                return (
                  <div key={JSON.stringify([summary.sessionContext?.deviceId, summary.employeeId, summary.id])} className="flex items-center">
                    {React.createElement(
                      conversationHref ? 'a' : 'button',
                      {
                        'data-testid': 'recent-conversation-row',
                        'data-chat-picker-row': pickerLayout || undefined,
                        'data-focused-conversation': isHighlightedConversation ? 'true' : undefined,
                        'data-open-in-dock': isOpenInDock ? 'true' : undefined,
                        'data-unread': isUnread ? 'true' : undefined,
                        ...(conversationHref
                          ? { href: conversationHref }
                          : { type: 'button' as const, disabled }),
                        onClick: (event: React.MouseEvent<HTMLAnchorElement | HTMLButtonElement>) =>
                          handleConversationLinkClick(event, summary, context),
                        className: `group relative flex ${previewFrameSrc ? 'min-h-[80px]' : 'min-h-[60px]'} min-w-0 flex-1 items-center rounded-lg px-3 py-2.5 text-left no-underline transition-all hover:bg-neutral-100 ${
                          isSelectedConversation
                            ? 'bg-blue-50 ring-1 ring-blue-200 [@media(prefers-color-scheme:dark)]:bg-blue-950 [@media(prefers-color-scheme:dark)]:ring-blue-700'
                            : ''
                        } ${
                          isOpenInDock
                            ? 'hover:ring-1 hover:ring-black/30 hover:shadow-[0_0_10px_rgba(0,0,0,0.22)]'
                            : ''
                        } ${disabled ? 'cursor-not-allowed opacity-60 hover:bg-transparent' : ''}`,
                      },
                      <>
                        <div className="flex min-h-0 w-full min-w-0 items-center gap-3 overflow-hidden">
                          {pickerLayout ? <PickerAvatar src={previewFrameSrc} /> : previewFrameSrc ? (
                            <span
                              className={`shrink-0 rounded-[10px] ${isSelectedConversation ? 'ring-2 ring-blue-400' : ''}`}
                            >
                              <EmployeeStreamThumbnail
                                src={previewFrameSrc}
                                className="h-14 w-[74px] rounded-[10px]"
                              />
                            </span>
                          ) : null}
                          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-hidden">
                            {/* Two lines, two things each: ticket and title on top, then the latest
                                message with its status right after it. */}
                            <div className="flex min-w-0 items-center gap-2">
                              {taskLabel ? (
                                <span className="aglit-chat-header-task-id shrink-0 rounded-md bg-neutral-100 px-1.5 py-0.5 text-[10px] font-semibold leading-none text-neutral-600">
                                  {taskLabel}
                                </span>
                              ) : null}
                              {displayTitle ? (
                                <div
                                  className={`min-w-0 flex-1 truncate text-[15px] normal-case tracking-normal text-neutral-950 ${isUnread ? 'font-bold' : 'font-medium'}`}
                                >
                                  {displayTitle}
                                </div>
                              ) : null}
                              {!pickerLayout && taskId && (todoProgress || taskCompletionStatus) ? (
                                <TaskCompletionIndicator taskId={taskId} taskCompletionStatus={taskCompletionStatus}
                                  progress={todoProgress ? todoProgress.completed / todoProgress.total : 0} sizeClass="h-4 w-4" iconSize={11} />
                              ) : null}
                              {!pickerLayout && isActive ? <ActiveChatIndicator compact /> : null}
                              {activityDate ? (
                                <time dateTime={activityDate.toISOString()} title={activityDate.toLocaleString()} className="shrink-0 text-[11px] tabular-nums text-neutral-500">
                                  {(activityDate.toDateString() === new Date().toDateString() ? pickerTime : pickerDate).format(activityDate)}
                                </time>
                              ) : null}
                            </div>
                            <div className="flex min-w-0 items-center gap-1.5">
                              {metadata?.badge ? (
                                <span className="flex-shrink-0 text-[10px] uppercase tracking-wide text-blue-300 bg-blue-500/10 border border-blue-400/30 rounded-full px-2 py-[2px]">
                                  {metadata.badge}
                                </span>
                              ) : customTag === 'agent-test' || customTag === 'tool-test' ? (
                                <Sparkles size={12} className="text-blue-300 flex-shrink-0" />
                              ) : null}
                              {previewText ? (
                                <div
                                  className={`min-w-0 truncate text-[13px] ${previewParts.latestIsReasoning ? 'italic' : ''} ${isUnread ? 'font-semibold text-neutral-950' : 'text-neutral-500'}`}
                                >
                                  {pickerLayout && previewParts.latestFromAssistant && previewText === assistantPreviewText && summary.agentName ? (
                                    <span className="font-medium">{summary.agentName}: </span>
                                  ) : null}
                                  {previewText}
                                </div>
                              ) : null}
                              {status ? <span className={pickerLayout ? 'ml-auto shrink-0' : 'shrink-0'}><ChatStatusBadge status={status} /></span> : null}
                            </div>
                          </div>
                        </div>
                      </>
                    )}
                    {disabled || isSynthetic ? null : renderStar(summary, displayTitle)}
                  </div>
                );
              }}
              </VirtualList>
              {isLoadingMoreHistory ? (
                <div className="py-2 text-center text-xs text-slate-400">
                  {t('chat.loadingMore')}
                </div>
              ) : null}
            </div>
          )}
        </div>
      )}

      {!hideHeader && !showSearchResults && visibleDisplaySummaries.length > 0 ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-8 rounded-b-[18px] bg-gradient-to-t from-white via-white/70 to-transparent" />
      ) : null}

      {/*
      <Dialog
        isOpen={showStopConfirm}
        onClose={() => {
          if (!isStoppingAll) {
            setShowStopConfirm(false);
          }
        }}
        title="Stop All Sessions"
      >
        <div className="space-y-3 text-sm text-slate-200">
          <p>
            This immediately cancels every running session, aborts in-flight tool executions,
            clears pending approvals, and stops all live streams (browser/desktop/terminal
            captures). Are you sure you want to continue?
          </p>
          <div className="flex justify-end gap-2 text-xs">
            <button
              type="button"
              className="rounded-md border border-slate-600/40 px-3 py-1 text-slate-300 hover:bg-slate-800 disabled:opacity-60"
              onClick={() => setShowStopConfirm(false)}
              disabled={isStoppingAll}
            >
              Cancel
            </button>
            <button
              type="button"
              className="rounded-md border border-rose-500/40 bg-rose-500/20 px-3 py-1 font-semibold text-rose-100 hover:bg-rose-500/30 disabled:opacity-60"
              onClick={handleStopAllSessions}
              disabled={isStoppingAll}
            >
              {isStoppingAll ? 'Stopping…' : 'Stop All Sessions'}
            </button>
          </div>
        </div>
      </Dialog>

      <ApprovalDialog
        isOpen={showApprovalDialog}
        onClose={() => setShowApprovalDialog(false)}
        pendingApprovals={pendingApprovals}
        page={approvalPage}
        setPage={setApprovalPage}
        pageSize={APPROVAL_PAGE_SIZE}
        refreshConversations={() => {
          if (includeRecentHistory) {
            void fetchSummaries(RECENT_CONVERSATIONS_PAGE_SIZE, 0, { force: true });
          }
        }}
        showSuccess={showSuccess}
        showError={showError}
      />
      */}
    </div>
  );
});

/*
interface ApprovalDialogProps {
  isOpen: boolean;
  onClose: () => void;
  pendingApprovals: PendingApprovalRow[];
  page: number;
  setPage: (page: number) => void;
  pageSize: number;
  refreshConversations: () => void;
  showSuccess: (message: string) => void;
  showError: (message: string) => void;
}

function ApprovalDialog({
  isOpen,
  onClose,
  pendingApprovals,
  page,
  setPage,
  pageSize,
  refreshConversations,
  showSuccess,
  showError,
}: ApprovalDialogProps) {
  const [isProcessing, setIsProcessing] = React.useState(false);

  const totalPages = Math.max(1, Math.ceil(pendingApprovals.length / pageSize));
  const currentPage = Math.min(page, totalPages - 1);
  const pageStart = currentPage * pageSize;
  const pageRows = pendingApprovals.slice(pageStart, pageStart + pageSize);

  React.useEffect(() => {
    if (!isOpen) {
      setIsProcessing(false);
    }
  }, [isOpen]);

  const closeDialog = () => {
    if (!isProcessing) {
      onClose();
    }
  };

  const performAction = async (
    rows: PendingApprovalRow[],
    action: 'approve' | 'reject',
    reason?: string
  ) => {
    if (rows.length === 0) {
      return;
    }

    setIsProcessing(true);

    const { approvePendingToolRequest, rejectPendingToolRequest } = await import(
      '../utils/chatApprovalRequests'
    );

    const results = await Promise.allSettled(
      rows.map(async row => {
        const { pausedAction } = row;
        const toolExecutionId = pausedAction.id;

        if (action === 'approve') {
          await approvePendingToolRequest({
            toolExecutionId,
            employeeId: row.employeeId,
            sessionId: row.sessionId,
          });
        } else {
          await rejectPendingToolRequest({
            toolExecutionId,
            employeeId: row.employeeId,
            reason: reason?.trim() || 'Rejected from Recent Conversations',
            sessionId: row.sessionId,
          });
        }
      })
    );

    setIsProcessing(false);

    const rejected = results.filter(result => result.status === 'rejected');
    if (rejected.length > 0) {
      showError('Some approvals failed. Check logs and try again.');
    } else {
      showSuccess(
        action === 'approve'
          ? 'Selected requests approved successfully.'
          : 'Selected requests rejected successfully.'
      );
    }

    refreshConversations();
  };

  const handleApproveRows = (rows: PendingApprovalRow[]) => performAction(rows, 'approve');

  const handleRejectRows = async (rows: PendingApprovalRow[], scope: 'page' | 'all') => {
    if (rows.length === 0) {
      return;
    }

    const defaultPrompt =
      scope === 'all'
        ? 'Provide a reason for rejecting all requests:'
        : 'Reason for rejection (optional):';
    const reasonInput = window.prompt(defaultPrompt, '');
    if (reasonInput === null) {
      return;
    }
    const reason = reasonInput.trim() || undefined;

    await performAction(rows, 'reject', reason);
  };

  const handleApproveAll = () => handleApproveRows(pendingApprovals);
  const handleRejectAll = () => handleRejectRows(pendingApprovals, 'all');
  const handleApprovePage = () => handleApproveRows(pageRows);
  const handleRejectPage = () => handleRejectRows(pageRows, 'page');

  const handleRowDecision = (row: PendingApprovalRow, action: 'approve' | 'reject') => {
    if (action === 'approve') {
      void handleApproveRows([row]);
    } else {
      void handleRejectRows([row], 'page');
    }
  };

  return (
    <Dialog isOpen={isOpen} onClose={closeDialog} title={t('chat.pendingToolApprovals')}>
      <div className="space-y-4">
        {pendingApprovals.length === 0 ? (
          <p className="text-sm text-slate-300">{t('chat.noPendingApprovals')}</p>
        ) : (
          <div className="space-y-3">
            <div className="overflow-hidden rounded-md border border-slate-700/60">
              <table className="w-full text-xs text-slate-200">
                <thead className="bg-slate-800/70 text-slate-300">
                  <tr>
                    <th className="px-3 py-2 text-left">{t('tasks.agent')}</th>
                    <th className="px-3 py-2 text-left">{t('common.nav.tools')}</th>
                    <th className="px-3 py-2 text-left">Reason</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map(row => (
                    <tr
                      key={`${row.sessionId}:${row.pausedAction.id}`}
                      className="even:bg-slate-900/40"
                    >
                      <td className="px-3 py-2 align-top">
                        <div className="font-medium text-slate-100">{row.agentName}</div>
                        <div className="text-[10px] text-slate-400">{t('chat.session', { id: row.sessionId })}</div>
                      </td>
                      <td className="px-3 py-2 align-top">
                        <div className="font-semibold text-slate-100">
                          {row.pausedAction.tool?.presentation?.displayName ??
                            row.pausedAction.tool?.name ??
                            'Unknown tool'}
                        </div>
                        {row.pausedAction.tool?.presentation?.resolvedToolId && (
                          <div className="text-[10px] text-slate-400">
                            {row.pausedAction.tool.presentation.resolvedToolId}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 align-top text-slate-200">
                        {row.pausedAction.message || 'Awaiting your approval.'}
                      </td>
                      <td className="px-3 py-2 align-top text-right">
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            className="rounded-md border border-emerald-400/40 bg-emerald-500/10 px-2 py-1 text-[11px] text-white hover:bg-emerald-500/20 disabled:opacity-60"
                            onClick={() => handleRowDecision(row, 'approve')}
                            disabled={isProcessing}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-white hover:bg-rose-500/20 disabled:opacity-60"
                            onClick={() => handleRowDecision(row, 'reject')}
                            disabled={isProcessing}
                          >
                            Reject
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between text-[11px] text-slate-300">
                <span>
                  {t('common.sessionHistory.pageOf', {
                    page: currentPage + 1,
                    total: totalPages,
                  })}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className="rounded-md border border-slate-600/40 px-2 py-1 hover:bg-slate-800 disabled:opacity-60"
                    onClick={() => setPage(Math.max(0, currentPage - 1))}
                    disabled={currentPage === 0 || isProcessing}
                  >
                    {t('common.action.previous')}
                  </button>
                  <button
                    type="button"
                    className="rounded-md border border-slate-600/40 px-2 py-1 hover:bg-slate-800 disabled:opacity-60"
                    onClick={() => setPage(Math.min(totalPages - 1, currentPage + 1))}
                    disabled={currentPage >= totalPages - 1 || isProcessing}
                  >
                    {t('common.action.next')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-700/60 pt-3 text-xs">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded-md border border-emerald-400/40 bg-emerald-500/10 px-3 py-1 font-medium text-white hover:bg-emerald-500/20 disabled:opacity-60"
              onClick={handleApprovePage}
              disabled={isProcessing || pageRows.length === 0}
            >
              Approve Page
            </button>
            <button
              type="button"
              className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-1 font-medium text-white hover:bg-rose-500/20 disabled:opacity-60"
              onClick={handleRejectPage}
              disabled={isProcessing || pageRows.length === 0}
            >
              Reject Page
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="rounded-md border border-emerald-400/60 bg-emerald-500/20 px-3 py-1 font-semibold text-white hover:bg-emerald-500/30 disabled:opacity-60"
              onClick={handleApproveAll}
              disabled={isProcessing || pendingApprovals.length === 0}
            >
              Autopilot
            </button>
            <button
              type="button"
              className="rounded-md border border-rose-500/60 bg-rose-500/20 px-3 py-1 font-semibold text-white hover:bg-rose-500/30 disabled:opacity-60"
              onClick={handleRejectAll}
              disabled={isProcessing || pendingApprovals.length === 0}
            >
              Reject All
            </button>
          </div>
        </div>

        <div className="flex justify-end gap-2 text-xs">
          <button
            type="button"
            className="rounded-md border border-slate-600/40 px-3 py-1 text-slate-300 hover:bg-slate-800 disabled:opacity-60"
            onClick={closeDialog}
            disabled={isProcessing}
          >
            Close
          </button>
        </div>
      </div>
    </Dialog>
  );
}
*/

/** Placeholder rows shaped like conversations while the first page loads. */
function ConversationListSkeleton({ label = 'Loading chats' }: { label?: string }) {
  return (
    <div role="status" aria-label={label} className="flex flex-col gap-1 px-1 py-1">
      {[72, 56, 64, 48].map((width, index) => (
        <div key={index} className="flex items-center gap-3 rounded-xl px-2 py-2.5" aria-hidden="true">
          <div className="aglit-skeleton-bar h-8 w-8 flex-none rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="aglit-skeleton-bar h-3" style={{ width: `${width}%` }} />
            <div className="aglit-skeleton-bar h-2.5" style={{ width: `${width - 24}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}
