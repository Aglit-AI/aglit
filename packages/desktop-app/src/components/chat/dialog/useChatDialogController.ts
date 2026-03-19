import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import type {
  AgentSecurityConfig,
  LiveStream,
  Provider,
  ProviderModelSettings,
  SessionBugReport,
  SessionConversation,
  SessionMessage,
  SessionMessageAttachment,
  SessionPausedAction,
  SessionTodoItem,
  ToolId,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  createToolPresentation,
  isValidToolId,
  sanitizeBugReports,
  WELL_KNOWN_APP_IDS,
} from '@aglit-ai/types';
import type {
  ChatAgentSummary,
  ChatAttachmentPayload,
  ChatDialogProps,
  StreamPreferences,
} from './types';
import {
  buildPendingApprovalFromToolStart,
  resolveToolApprovalSignal,
  useToolApprovalNotifications,
} from './useToolApproval';
import { deriveQueuedTodoPendingCount, isTodoPendingLikeStatus } from './todoPendingCount';

import {
  examplePhrasesToStrings,
  ExamplePhraseWithTags,
  filterExamplePhrasesByTags,
  normalizeExamplePhraseList,
  normalizeProviderInput,
  providerDisplayLabel,
} from '@aglit-ai/types';
import { chatAPI } from '../../../api/chat-api';
import { p1_chatTools, p1_todoTools } from '../../../generated/tool-client';
import { typedApi } from '../../../api/desktop-api';
import analyticsService from '../../../analytics';
import { executeTool } from '../../../hooks/useToolsAPI';
import type { ApiAgent } from '../../../types/api';
import { sessionEventsManager } from '../../../hooks/internal/sessionEventsManager';
import {
  sseSubscriptionManager,
  type SSEConnectionState,
} from '../../../hooks/internal/sseSubscriptionManager';
import { streamProviderInvocation } from '../../../hooks/useProviderInvocationStream';
import { useToast } from '../../../hooks/useToast';
import { fetchSuggestedPhrases, type SuggestedPhrasesResponse } from '../../../hooks/useAgents';
import type { Agent } from '../../../stores/agentStore';
import {
  SKETCH_APP_ICON,
  SKETCH_APP_ID,
  SKETCH_APP_NAME,
  SKETCH_WINDOW_NAME,
} from '../sketch/sketchConstants';
import { useAgentStore } from '../../../stores/agentStore';
import {
  getLatestTerminalText,
  useLiveStreamStore,
  type SessionStreamMap,
} from '../../../stores/liveStreamStore';
import { useProviderSettingsStore } from '../../../stores/providerSettingsStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import {
  mergeSessionContext,
  useSessionConversationStore,
} from '../../../stores/sessionConversationStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { ENABLE_SESSION_DEBUG_LOGS, sessionDebugLog } from '../../../utils/debugFlags';
import { openExternalUrl } from '../../../utils/externalLinks';
import { ensureAskPrefix } from '../../../utils/messagePrefix';
import { requireTouchId, shouldRequireTouchId } from '../../../utils/touchId';
import { resolveToolReason } from '../utils/toolReason';
import { normalizeToolIdentifier } from '../toolIdentifiers';

const FORCED_LIVE_STREAM_HYDRATION_INTERVAL_MS = 10_000;
const LIVE_STREAM_HYDRATION_TAIL = 120;
const OLDER_SESSION_HISTORY_PAGE_SIZE = 40;
const INITIAL_SESSION_HISTORY_PAGE_SIZE = 80;
const PROACTIVE_PHRASE_FETCH_DELAY_MS = 2200;
const PROACTIVE_PHRASE_CACHE_VERSION = 'v3';
const PROACTIVE_PHRASE_TARGET_COUNT = 6;
const DEFAULT_QUEUED_MESSAGE_PHRASES = [
  "Got it, I'll get to that next.",
  "Noted, I'll handle that shortly.",
  'Added to my queue.',
  "I'll address that in a moment.",
  'Queued up, one moment.',
];
type CachedProactivePhraseEntry = {
  updatedAt: number;
  phrases: Array<{ phrase: string; tags?: string[] }>;
};
const proactivePhraseAppCache = new Map<string, CachedProactivePhraseEntry>();
const isTaskBackedSessionId = (value?: string | null): boolean =>
  typeof value === 'string' && value.trim().toLowerCase().startsWith('task-');
const QUOTA_ERROR_TOKENS = [
  'quota exceeded',
  'resource exhausted',
  'insufficient quota',
  'billing',
  'rate limit',
  'too many requests',
  'usage limit',
  'usage limits',
  'http 429',
  'error 429',
  'status 429',
  '429',
];
const AUTH_ERROR_TOKENS = [
  'unauthorized',
  'unauthorised',
  'authentication required',
  'auth required',
  'unauthenticated',
  'invalid api key',
  'invalid_api_key',
  'invalid token',
  'token expired',
  'expired token',
  'verify your account',
  'account verification',
  'verification required',
  'verify your identity',
  'permission denied',
  'permission_denied',
  'forbidden',
  'validation_required',
  'http 401',
  'status 401',
  'error 401',
  '401',
  'http 403',
  'status 403',
  'error 403',
  '403',
];
const TERMINAL_CAPACITY_TOKENS = ['terminal quota', 'terminalquotaerror', 'terminal capacity'];
const TRANSIENT_CAPACITY_TOKENS = [
  'exhausted your capacity',
  'capacity on this model',
  'quota will reset after',
  'limit will reset after',
  'retryablequotaerror',
  'retryable quota',
  'capacity throttling',
];
const QUOTA_ERROR_PHRASE = "you've used up your limits";
const HARD_QUOTA_TOKENS = [
  // "Hard" quota: user action required (upgrade / swap account / wait for reset).
  "you've used up your limits",
  'used up your limits',
  'usage limit reached',
  'usage limit',
  'purchase more credits',
  'buy more credits',
  'credits remaining',
  'your limit resets',
  'limit resets',
  'limit will reset',
  'upgrade your plan',
  'upgrade to',
  'billing required',
  'payment required',
  'plan required',
  'subscription required',
];
const MAX_PROVIDER_EVENT_DETAIL_CHARS = 320;

const normalizeProviderEventDetail = (value: string): string | null => {
  const compact = value.replace(/\s+/g, ' ').trim();
  if (!compact) {
    return null;
  }
  return compact.length > MAX_PROVIDER_EVENT_DETAIL_CHARS
    ? `${compact.slice(0, MAX_PROVIDER_EVENT_DETAIL_CHARS).trimEnd()}…`
    : compact;
};

const extractProviderEventDetailText = (value: unknown, depth: number = 0): string | null => {
  if (depth > 2 || value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    return normalizeProviderEventDetail(value);
  }

  if (typeof value !== 'object') {
    return null;
  }

  const record = value as Record<string, unknown>;
  const keys = ['detail', 'error', 'message', 'reason', 'stderr', 'stdout'] as const;
  for (const key of keys) {
    const candidate = extractProviderEventDetailText(record[key], depth + 1);
    if (candidate) {
      return candidate;
    }
  }

  return null;
};

const isGenericProviderFailureMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized === 'sorry, something went wrong. please try again later.' ||
    normalized.endsWith('encountered an error and stopped responding.')
  );
};

const isHardQuotaMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return HARD_QUOTA_TOKENS.some(token => normalized.includes(token));
};

const isQuotaErrorMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (normalized.includes(QUOTA_ERROR_PHRASE)) {
    return true;
  }
  if (normalized.includes('quota') || normalized.includes('resource exhausted')) {
    return true;
  }
  return QUOTA_ERROR_TOKENS.some(token => normalized.includes(token));
};

export const isTerminalCapacityMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return TERMINAL_CAPACITY_TOKENS.some(token => normalized.includes(token));
};

export const isTransientCapacityMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (isTerminalCapacityMessage(value)) {
    return true;
  }
  return TRANSIENT_CAPACITY_TOKENS.some(token => normalized.includes(token));
};

type ExecutionApprovalStatus = NonNullable<ToolExecutionRecord['approvalStatus']>;

const normalizeApprovalStatus = (
  value: string | null | undefined
): ExecutionApprovalStatus | undefined => {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'pending' || normalized === 'approved' || normalized === 'rejected') {
    return normalized;
  }
  if (normalized === 'not_required') {
    return 'approved';
  }
  return undefined;
};

export const resolveCompletionApprovalStatus = ({
  completionApprovalStatus,
  previousApprovalStatus,
  isError,
}: {
  completionApprovalStatus?: string | null;
  previousApprovalStatus?: string | null;
  isError: boolean;
}): ExecutionApprovalStatus | undefined => {
  const normalizedCompletion = normalizeApprovalStatus(completionApprovalStatus);
  if (normalizedCompletion) {
    return normalizedCompletion;
  }
  const normalizedPrevious = normalizeApprovalStatus(previousApprovalStatus);
  if (normalizedPrevious === 'pending') {
    return isError ? 'rejected' : 'approved';
  }
  return normalizedPrevious;
};

const isAuthErrorMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return AUTH_ERROR_TOKENS.some(token => normalized.includes(token));
};

const hasAuthStatus = (value: unknown): boolean => {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === 'number') {
    return value === 401 || value === 403;
  }
  if (typeof value === 'string') {
    return /\b(401|403)\b/.test(value);
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return (
      hasAuthStatus(record.status) ||
      hasAuthStatus(record.statusCode) ||
      hasAuthStatus(record.httpStatus) ||
      hasAuthStatus(record.code) ||
      hasAuthStatus(record.errorCode)
    );
  }
  return false;
};

export const resolveSessionIdForRef = ({
  sessionId,
  initialSessionId,
  currentSessionId,
  previousSessionId,
  normalize,
}: {
  sessionId: string | null;
  initialSessionId?: string | null;
  currentSessionId?: string | null;
  previousSessionId?: string | null;
  normalize: (value?: string | null) => string | null;
}): string | null => {
  return (
    normalize(sessionId) ??
    normalize(initialSessionId) ??
    normalize(currentSessionId) ??
    normalize(previousSessionId) ??
    null
  );
};

// Event types that should be forwarded to the avatar overlay
const AVATAR_OVERLAY_EVENT_TYPES = new Set([
  'text_delta',
  'message_added',
  'tool_started',
  'tool_start',
  'tool_complete',
  'tool_error',
  'thinking',
  'session_stop',
  'turn_complete',
  'live_stream_event',
  'live_stream_snapshot',
]);

// Tool names that have coordinate data for border drawing
const BORDER_DRAWING_TOOLS = new Set([
  'p1_desktop_click',
  'p1_desktop_type',
  'p1_desktop_view_application',
  'p1_desktop_scroll',
  'p1_browser_click',
  'p1_browser_type',
  'p1_browser_navigate',
]);
const TOOL_APPROVAL_TOUCH_ID_TTL_MS = 30000;
const QUEUED_MESSAGE_DEDUPE_WINDOW_MS = 3000;
const QUEUED_TODO_REFRESH_CACHE_MS = 1500;
const QUEUED_TODO_FORCE_REFRESH_COOLDOWN_MS = 1200;
const QUEUED_TODO_CACHE_MAX_AGE_MS = 10 * 60 * 1000;
const SESSION_HYDRATION_FORCE_COOLDOWN_MS = 1200;
const RECENT_TOOL_HYDRATION_FORCE_COOLDOWN_MS = 1200;
const STREAM_STALE_BASE_MS = 15000;
const STREAM_STALE_WITH_TEXT_MS = 20000;
const STREAM_STALE_WHILE_RECONNECTING_MS = 6000;
const STREAM_RECOVERY_RETRY_MS = 10000;
const EXECUTING_TOOL_ACTIVE_GRACE_MS = 2 * 60 * 1000;
const TEXT_CHAT_SLOW_FILLER_VARIATIONS = [
  'Give me a second.',
  'Still thinking.',
  'Sorry, this is taking a bit longer.',
  'Working through it now.',
  'I am still on it.',
  'Thanks for your patience.',
  'Hang tight, almost there.',
  'I am checking a few things.',
  'I am still processing that.',
  'Taking a little longer than usual.',
  'I am validating the details.',
  'Still working through the response.',
  'I have not forgotten, still thinking.',
  'Almost done, thanks for waiting.',
] as const;

const RECENT_CHAT_CONTROLLER_DEBUG =
  typeof window !== 'undefined' && (window as any).__AGLIT_DEBUG_RECENT_CHAT__ === true;

const logRecentChatDebug = (message: string, payload?: Record<string, unknown>): void => {
  if (!RECENT_CHAT_CONTROLLER_DEBUG) {
    return;
  }
  if (!payload) {
    console.log(`[RecentChatDebug][Controller] ${message}`);
    return;
  }

  try {
    console.log(`[RecentChatDebug][Controller] ${message} ${JSON.stringify(payload)}`);
  } catch (error) {
    console.log(`[RecentChatDebug][Controller] ${message}`, payload, error);
  }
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

export const shouldQueueTextInputForPendingApproval = (
  approvalStatus: string | null | undefined
): boolean => normalizeApprovalStatus(approvalStatus) === 'pending';

export const shouldSuppressSlowTextFillers = ({
  approvalStatus,
  sessionHasPendingApproval,
  chatProvider,
}: {
  approvalStatus: string | null | undefined;
  sessionHasPendingApproval: boolean;
  chatProvider?: Provider | null;
}): boolean =>
  chatProvider === 'gemini' ||
  sessionHasPendingApproval ||
  shouldQueueTextInputForPendingApproval(approvalStatus);

const hasAssistantDisplayableContent = (message: {
  messageType?: string;
  metadata?: unknown;
  content?: unknown;
}): boolean => {
  const metadata =
    message.metadata && typeof message.metadata === 'object'
      ? (message.metadata as Record<string, unknown>)
      : null;
  const text = typeof message.content === 'string' ? message.content.trim() : '';
  const metadataMessageType =
    typeof metadata?.messageType === 'string' ? metadata.messageType.trim().toLowerCase() : '';
  return (
    text.length > 0 ||
    message.messageType === 'message' ||
    metadataMessageType === 'message' ||
    metadata?.fromRespondToUserTool === true
  );
};

export const hasAnyAssistantMessage = (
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

// Legacy name retained for existing call sites/tests.
export const hasAssistantThoughtAfterLastUser = hasAnyAssistantMessage;

type QueuedTodoSnapshot = {
  items: SessionTodoItem[];
  pendingCount: number;
  fetchedAt: number;
};

const queuedTodoRefreshInflight = new Map<string, Promise<QueuedTodoSnapshot | null>>();
const queuedTodoRefreshCache = new Map<string, QueuedTodoSnapshot>();

const isWindowsPlatform = (): boolean => {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const platform = navigator.platform?.toLowerCase() ?? '';
  const userAgent = navigator.userAgent?.toLowerCase() ?? '';
  return platform.includes('win') || userAgent.includes('windows');
};
const normalizeProviderSettings = (settings?: ProviderModelSettings | null) => ({
  chatProvider: settings?.chatProvider ?? null,
  chatModel: settings?.chatModel ?? null,
  visionProvider: settings?.visionProvider ?? null,
  visionModel: settings?.visionModel ?? null,
});

const areProviderSettingsEqual = (
  left?: ProviderModelSettings | null,
  right?: ProviderModelSettings | null
) => {
  const a = normalizeProviderSettings(left);
  const b = normalizeProviderSettings(right);
  return (
    a.chatProvider === b.chatProvider &&
    a.chatModel === b.chatModel &&
    a.visionProvider === b.visionProvider &&
    a.visionModel === b.visionModel
  );
};

/**
 * Extract screen coordinates from tool arguments for border drawing.
 * Returns bounds if the tool has coordinate data, null otherwise.
 */
const extractToolBounds = (
  toolName: string,
  args: Record<string, any> | undefined
): {
  x: number;
  y: number;
  width: number;
  height: number;
  action: 'view' | 'click' | 'type';
} | null => {
  if (!args || !BORDER_DRAWING_TOOLS.has(toolName)) {
    return null;
  }

  // Determine action type based on tool name
  let action: 'view' | 'click' | 'type' = 'view';
  if (toolName.includes('click')) {
    action = 'click';
  } else if (toolName.includes('type')) {
    action = 'type';
  }

  // For click/type tools, create a small box around the click point
  if (typeof args.x === 'number' && typeof args.y === 'number') {
    // These could be window coordinates - we'd need screen coordinates
    // For now, create a 50x50 box around the point (this is approximate)
    const screenX = args.screenX ?? args.x;
    const screenY = args.screenY ?? args.y;
    return {
      x: screenX - 25,
      y: screenY - 25,
      width: 50,
      height: 50,
      action,
    };
  }

  // For view/screenshot tools with window bounds
  if (args.windowBounds && typeof args.windowBounds === 'object') {
    const bounds = args.windowBounds;
    if (
      typeof bounds.x === 'number' &&
      typeof bounds.y === 'number' &&
      typeof bounds.width === 'number' &&
      typeof bounds.height === 'number'
    ) {
      return { ...bounds, action };
    }
  }

  return null;
};

/**
 * Forward session events to the avatar overlay window if active.
 * Uses the Electron IPC bridge to communicate with the overlay.
 * Also draws borders for tool executions with coordinate data.
 */
const forwardEventToAvatarOverlay = (
  sessionId: string,
  eventType: string,
  payload: unknown
): void => {
  const normalizedEventType = eventType === 'tool_started' ? 'tool_start' : eventType;
  // Only forward relevant event types
  if (!AVATAR_OVERLAY_EVENT_TYPES.has(normalizedEventType)) {
    return;
  }

  // Check if avatar mode API is available
  const electronAPI = (window as any).electronAPI;
  if (!electronAPI?.avatarMode) {
    return;
  }

  // Forward the event to the avatar overlay
  if (electronAPI.avatarMode.forwardSessionEvent) {
    electronAPI.avatarMode.forwardSessionEvent(sessionId, normalizedEventType, payload);
  }

  // Draw borders for tool_start events with coordinate data
  if (normalizedEventType === 'tool_start' && electronAPI.avatarMode.drawBorder) {
    const event = payload as {
      data?: { toolName?: string; name?: string; arguments?: Record<string, any> };
    };
    const toolData = event?.data;
    const toolName = toolData?.toolName || toolData?.name || '';
    const args = toolData?.arguments;

    const bounds = extractToolBounds(toolName, args);
    if (bounds) {
      electronAPI.avatarMode.drawBorder({
        ...bounds,
        toolName,
        duration: 3000, // Show border for 3 seconds
      });
    }
  }

  // Clear borders on session stop
  if (
    (normalizedEventType === 'session_stop' || normalizedEventType === 'turn_complete') &&
    electronAPI.avatarMode.clearBorders
  ) {
    electronAPI.avatarMode.clearBorders();
  }
};

// Debug logging utility - sends logs to main.log via API endpoint
const debugLogToMain = (
  message: string,
  data?: unknown,
  level: 'info' | 'warn' | 'error' = 'info'
): void => {
  if (!ENABLE_SESSION_DEBUG_LOGS) {
    return;
  }
  try {
    void fetch('/debug/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, data, level }),
    }).catch(() => {
      // Silently ignore - this is debug logging
    });
  } catch {
    // Silently ignore
  }
};

type StreamEvent = {
  type: string;
  data?: unknown;
  message?: {
    role?: string;
    content?: unknown;
    timestamp?: string | number;
  };
  [key: string]: unknown;
  __serverTiming?: {
    emittedAt?: number;
    sourceTimestamp?: number;
    ingestLagMs?: number;
  };
};

type ProviderQuotaDialogState = {
  provider: Provider | null;
  providerLabel: string;
  message: string;
  sessionId: string;
  kind: 'quota' | 'account';
};

type ProviderAuthRequiredPayload = {
  provider: Provider | null;
  providerLabel: string;
  sessionId: string;
  message?: string | null;
  retryMessage?: string | null;
};

type ToolStreamPayload = {
  /** Unique ID for this tool execution - always required */
  id: string;
  /** Tool name (canonical ID) */
  toolName?: string;
  /** Tool name (alternative field) */
  name?: string;
  /** Tool arguments */
  arguments?: unknown;
  /** Additional metadata */
  metadata?: Record<string, unknown> | null;
  [key: string]: unknown;
};

type ToolDialogUpdate = {
  kind: SessionConversation['sessionContext']['lastDialogKind'];
  text: string;
};

const resolveToolDialogUpdate = (
  payload: ToolStreamPayload & {
    toolName?: string;
    name?: string;
    displayName?: string;
    result?: unknown;
  }
): ToolDialogUpdate | null => {
  const toolName = payload.toolName || payload.name || 'tool';
  const toolArgs = (payload.arguments as Record<string, any>) ?? {};
  if (toolName === 'p1_system' && toolArgs?.action === 'wait_for_message') {
    return null;
  }
  if (
    toolName === 'p1_system' &&
    toolArgs?.action === 'respond_to_user' &&
    typeof toolArgs.finalMessage === 'string'
  ) {
    const trimmed = toolArgs.finalMessage.trim();
    return trimmed ? { kind: 'assistant', text: trimmed } : null;
  }
  if (
    toolName === 'p1_avatar' &&
    toolArgs?.action === 'speak' &&
    typeof toolArgs.text === 'string'
  ) {
    const trimmed = toolArgs.text.trim();
    return trimmed ? { kind: 'spoken', text: trimmed } : null;
  }
  const reason = resolveToolReason({
    toolName,
    arguments: toolArgs,
    metadata: payload.metadata as Record<string, unknown>,
    result: payload.result as Record<string, unknown> | null,
  } as ToolExecutionRecord);
  const fallback =
    reason || (typeof payload.displayName === 'string' ? payload.displayName : toolName);
  const trimmed = typeof fallback === 'string' ? fallback.trim() : '';
  return trimmed ? { kind: 'tool', text: trimmed } : null;
};

const toAgentSummary = (input: Agent | ApiAgent | null | undefined): ChatAgentSummary | null => {
  if (!input) {
    return null;
  }
  const withPicture = input as { picture?: string | null; avatarUrl?: string | null };
  const resolvedPicture =
    typeof withPicture.picture === 'string' && withPicture.picture.trim()
      ? withPicture.picture
      : typeof withPicture.avatarUrl === 'string' && withPicture.avatarUrl.trim()
        ? withPicture.avatarUrl
        : null;
  // Extract security config with profile IDs
  const inputSecurityConfig = (input as ApiAgent).securityConfig as AgentSecurityConfig | undefined;
  const securityConfig = inputSecurityConfig
    ? {
        browserProfileId: inputSecurityConfig.browserProfileId,
        terminalProfileId: inputSecurityConfig.terminalProfileId,
        desktopAppProfileId: inputSecurityConfig.desktopAppProfileId,
      }
    : undefined;
  // Extract provider settings
  const inputProviderSettings = (input as ApiAgent).providerSettings as
    | ProviderModelSettings
    | undefined;
  const rawIntroductionPhrases = (input as { introductionPhrases?: unknown }).introductionPhrases;
  const introductionPhrases = Array.isArray(rawIntroductionPhrases)
    ? rawIntroductionPhrases
        .map(entry => (typeof entry === 'string' ? entry.trim() : ''))
        .filter(Boolean)
    : [];
  const rawFillerPhrases = (input as { fillerPhrases?: unknown }).fillerPhrases;
  const fillerPhrases = Array.isArray(rawFillerPhrases)
    ? rawFillerPhrases.map(entry => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean)
    : [];
  const rawToolIds = Array.isArray((input as ApiAgent).toolIds)
    ? (input as ApiAgent).toolIds
    : undefined;
  const toolIds = rawToolIds
    ? rawToolIds.filter((id): id is ToolId => typeof id === 'string' && isValidToolId(id))
    : undefined;
  const inputVersion = (input as { version?: unknown }).version;
  // Extract wake words from agent config
  const rawWakeWords = (input as { wakeWords?: unknown }).wakeWords;
  const wakeWords = Array.isArray(rawWakeWords)
    ? rawWakeWords.map(w => (typeof w === 'string' ? w.trim() : '')).filter(Boolean)
    : undefined;
  return {
    id: input.id,
    name: input.name,
    shortDescription: input.shortDescription,
    description: input.description,
    picture: resolvedPicture,
    examplePhrases: input.examplePhrases ?? [],
    introductionPhrases,
    fillerPhrases,
    version: typeof inputVersion === 'number' ? inputVersion : null,
    toolIds,
    securityConfig,
    providerSettings: inputProviderSettings,
    wakeWords,
  };
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const stripLeadingRoleLabel = (value: string): string => {
  const trimmed = value.trimStart();
  if (/^(user|assistant):/i.test(trimmed)) {
    return trimmed.slice(trimmed.indexOf(':') + 1).trimStart();
  }
  return trimmed;
};

const stripSystemPromptPrefix = (content: string): string => {
  if (typeof content !== 'string') {
    return content;
  }

  const trimmed = content.trimStart();
  const hasSystemPrefix = trimmed.toLowerCase().startsWith('system:');
  if (!hasSystemPrefix) {
    return stripLeadingRoleLabel(trimmed);
  }

  const normalized = trimmed.replace(/\r\n/g, '\n');
  const afterLabel = normalized.slice(normalized.indexOf(':') + 1).trimStart();
  if (!afterLabel) {
    return '';
  }

  const doubleGap = afterLabel.indexOf('\n\n');
  if (doubleGap !== -1) {
    const remainder = afterLabel.slice(doubleGap + 2).trimStart();
    if (remainder.length > 0) {
      return stripLeadingRoleLabel(remainder);
    }
  }

  const firstBreak = afterLabel.indexOf('\n');
  if (firstBreak !== -1) {
    const remainder = afterLabel.slice(firstBreak + 1).trimStart();
    if (remainder.length > 0) {
      return stripLeadingRoleLabel(remainder);
    }
  }

  return stripLeadingRoleLabel(afterLabel);
};

const sanitizeConversationUserMessages = (
  conversation: SessionConversation
): SessionConversation => {
  if (!conversation?.messages || conversation.messages.length === 0) {
    return conversation;
  }

  let mutated = false;
  const sanitizedMessages = conversation.messages.map(message => {
    if (message.role === 'user' && typeof message.content === 'string') {
      const sanitized = stripSystemPromptPrefix(message.content);
      if (sanitized !== message.content) {
        mutated = true;
        return {
          ...message,
          content: sanitized,
        };
      }
    }
    return message;
  });

  if (!mutated) {
    return conversation;
  }

  return {
    ...conversation,
    messages: sanitizedMessages,
  };
};

const isMcpToolExecution = (execution: ToolExecutionRecord): boolean => {
  const name = typeof execution.toolName === 'string' ? execution.toolName : '';
  return name.startsWith('mcp__');
};

const isPlaceholderResult = (value: any): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  return value.trim().toUpperCase().includes('PENDING_APPROVAL');
};

const hasMeaningfulResult = (execution: ToolExecutionRecord | undefined): boolean => {
  if (!execution) {
    return false;
  }
  const result = execution.result;
  if (result === null || typeof result === 'undefined') {
    return false;
  }
  if (isPlaceholderResult(result)) {
    return false;
  }
  return true;
};

const sanitizeExecutionResult = (execution: ToolExecutionRecord): ToolExecutionRecord => {
  const metadataRequiresApproval = execution.metadata?.requiresApproval === true;
  const topLevelRequiresApproval = execution.requiresApproval === true;
  const actuallyRequiresApproval = metadataRequiresApproval || topLevelRequiresApproval;

  if (isPlaceholderResult(execution.result)) {
    return {
      ...execution,
      result: undefined,
      approvalStatus: execution.approvalStatus === 'pending' ? 'pending' : execution.approvalStatus,
      requiresApproval: actuallyRequiresApproval
        ? actuallyRequiresApproval
        : execution.requiresApproval,
    };
  }

  if (
    execution.approvalStatus &&
    execution.approvalStatus !== 'pending' &&
    execution.requiresApproval
  ) {
    return {
      ...execution,
      requiresApproval: false,
    };
  }

  return execution;
};

export const isPendingApprovalExecution = (execution: ToolExecutionRecord): boolean => {
  const normalizedExecutionStatus = normalizeApprovalStatus(execution.approvalStatus);
  if (normalizedExecutionStatus && normalizedExecutionStatus !== 'pending') {
    return false;
  }
  if (normalizedExecutionStatus === 'pending') {
    return true;
  }
  const metadataStatus =
    typeof execution.metadata?.approvalStatus === 'string' ? execution.metadata.approvalStatus : '';
  const normalizedMetadataStatus = normalizeApprovalStatus(metadataStatus);
  if (normalizedMetadataStatus && normalizedMetadataStatus !== 'pending') {
    return false;
  }
  if (normalizedMetadataStatus === 'pending') {
    return true;
  }
  if (isPlaceholderResult(execution.result)) {
    return true;
  }
  const resultRecord =
    execution.result && typeof execution.result === 'object'
      ? (execution.result as Record<string, unknown>)
      : null;
  const resultMeta =
    resultRecord && resultRecord._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  const resultMetaApprovalStatus =
    typeof resultMeta?.approvalStatus === 'string' ? resultMeta.approvalStatus : null;
  const normalizedResultMetaApprovalStatus = normalizeApprovalStatus(resultMetaApprovalStatus);
  if (normalizedResultMetaApprovalStatus && normalizedResultMetaApprovalStatus !== 'pending') {
    return false;
  }
  if (normalizedResultMetaApprovalStatus === 'pending') {
    return true;
  }
  const resultMetaStatus =
    resultMeta && resultMeta.result && typeof resultMeta.result === 'object'
      ? (resultMeta.result as Record<string, unknown>).status
      : null;
  if (
    typeof resultMetaStatus === 'string' &&
    resultMetaStatus.toLowerCase() === 'pending_approval'
  ) {
    return true;
  }
  const resultStatus =
    typeof resultRecord?.status === 'string' ? resultRecord.status.toLowerCase() : '';
  return resultStatus === 'pending_approval' || resultMeta?.approvalRequired === true;
};

const isExecuteToolsWrapper = (
  toolNameOrId: string | null | undefined,
  args: Record<string, unknown> | null | undefined,
  result?: unknown
): boolean => {
  const normalizedTool = normalizeToolIdentifier(toolNameOrId ?? '');
  const action = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : '';
  const hasNestedTools = Array.isArray(args?.calls) || Array.isArray(args?.tools);
  const resultRecord =
    result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
  const resultMeta =
    resultRecord?._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  const resultMetaResult =
    resultMeta?.result && typeof resultMeta.result === 'object'
      ? (resultMeta.result as Record<string, unknown>)
      : null;
  const hasResultChildren =
    (Array.isArray(resultMetaResult?.childTools) && resultMetaResult.childTools.length > 0) ||
    (Array.isArray(resultRecord?.childTools) && resultRecord.childTools.length > 0) ||
    (Array.isArray(resultRecord?.results) && resultRecord.results.length > 0);
  if (
    normalizedTool === 'system_execute_tools_internal' ||
    normalizedTool === 'p1_system_execute_tools'
  ) {
    return action === 'execute_tools' || hasNestedTools || hasResultChildren;
  }
  if (normalizedTool === 'p1_system' || normalizedTool.startsWith('p1_system_')) {
    const suffixAction = normalizedTool.startsWith('p1_system_')
      ? normalizedTool.slice('p1_system_'.length)
      : '';
    const effectiveAction = action || suffixAction;
    return (
      effectiveAction === 'execute_tools' ||
      (effectiveAction.length === 0 && (hasNestedTools || hasResultChildren))
    );
  }
  return false;
};

const isExecuteToolsPendingApproval = (
  pendingApproval: SessionPausedAction | null | undefined
): boolean => {
  if (!pendingApproval?.tool) {
    return false;
  }
  const presentationResolvedToolId =
    typeof pendingApproval.tool.presentation?.resolvedToolId === 'string' &&
    pendingApproval.tool.presentation.resolvedToolId.trim().length > 0
      ? pendingApproval.tool.presentation.resolvedToolId.trim()
      : null;
  const args =
    pendingApproval.tool.arguments && typeof pendingApproval.tool.arguments === 'object'
      ? (pendingApproval.tool.arguments as Record<string, unknown>)
      : null;
  return isExecuteToolsWrapper(presentationResolvedToolId ?? pendingApproval.tool.name, args);
};

const isExecuteToolsPendingExecution = (execution: ToolExecutionRecord): boolean => {
  const args =
    execution.arguments && typeof execution.arguments === 'object'
      ? (execution.arguments as Record<string, unknown>)
      : null;
  const toolNameOrId =
    typeof execution.toolId === 'string'
      ? execution.toolId
      : typeof execution.toolName === 'string'
        ? execution.toolName
        : null;
  return isExecuteToolsWrapper(toolNameOrId, args, execution.result);
};

const resolveExecuteToolsParentExecutionId = (
  metadata: Record<string, unknown> | null | undefined
): string | null => {
  if (!metadata || typeof metadata !== 'object') {
    return null;
  }
  const directParentId =
    typeof metadata.executeToolsParentExecutionId === 'string'
      ? metadata.executeToolsParentExecutionId.trim()
      : '';
  if (directParentId.length > 0) {
    return directParentId;
  }
  const fallbackParentId =
    typeof metadata.parentExecutionId === 'string' ? metadata.parentExecutionId.trim() : '';
  return fallbackParentId.length > 0 ? fallbackParentId : null;
};

const buildExecuteToolsPendingArguments = (
  execution: ToolExecutionRecord,
  toolName: string | null | undefined
): Record<string, any> => {
  const baseArgs =
    execution.arguments && typeof execution.arguments === 'object'
      ? ({ ...(execution.arguments as Record<string, any>) } as Record<string, any>)
      : {};
  if (!isExecuteToolsWrapper(toolName, baseArgs, execution.result)) {
    return baseArgs;
  }

  const resultRecord =
    execution.result && typeof execution.result === 'object'
      ? (execution.result as Record<string, unknown>)
      : null;
  const resultMeta =
    resultRecord?._meta && typeof resultRecord._meta === 'object'
      ? (resultRecord._meta as Record<string, unknown>)
      : null;
  const resultMetaResult =
    resultMeta?.result && typeof resultMeta.result === 'object'
      ? (resultMeta.result as Record<string, unknown>)
      : null;
  const childToolsSource = Array.isArray(resultMetaResult?.childTools)
    ? resultMetaResult.childTools
    : Array.isArray(resultRecord?.childTools)
      ? resultRecord.childTools
      : [];
  if (childToolsSource.length === 0) {
    return baseArgs;
  }

  const resultChildren = childToolsSource
    .map(entry => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return null;
      }
      const record = entry as Record<string, unknown>;
      const childToolName =
        typeof record.toolName === 'string' && record.toolName.trim().length > 0
          ? record.toolName.trim()
          : typeof record.name === 'string' && record.name.trim().length > 0
            ? record.name.trim()
            : null;
      if (!childToolName) {
        return null;
      }
      const childToolExecutionId =
        typeof record.toolExecutionId === 'string' && record.toolExecutionId.trim().length > 0
          ? record.toolExecutionId.trim()
          : typeof record.callId === 'string' && record.callId.trim().length > 0
            ? record.callId.trim()
            : null;
      return {
        toolName: childToolName,
        toolExecutionId: childToolExecutionId,
        displayName:
          typeof record.displayName === 'string' && record.displayName.trim().length > 0
            ? record.displayName.trim()
            : null,
        resolvedToolId:
          typeof record.resolvedToolId === 'string' && record.resolvedToolId.trim().length > 0
            ? record.resolvedToolId.trim()
            : null,
        actionLabel:
          typeof record.actionLabel === 'string' && record.actionLabel.trim().length > 0
            ? record.actionLabel.trim()
            : null,
        appIcon:
          typeof record.appIcon === 'string' && record.appIcon.trim().length > 0
            ? record.appIcon.trim()
            : null,
        appId:
          typeof record.appId === 'string' && record.appId.trim().length > 0
            ? record.appId.trim()
            : null,
        approvalRequest:
          typeof record.x_aglit_ai_approval_request === 'string' &&
          record.x_aglit_ai_approval_request.trim().length > 0
            ? record.x_aglit_ai_approval_request.trim()
            : null,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  if (resultChildren.length === 0) {
    return baseArgs;
  }

  const existingCalls = Array.isArray(baseArgs.calls)
    ? [...(baseArgs.calls as Array<Record<string, unknown>>)]
    : Array.isArray(baseArgs.tools)
      ? [...(baseArgs.tools as Array<Record<string, unknown>>)]
      : [];
  const mergedCount = Math.max(existingCalls.length, resultChildren.length);
  const mergedCalls = Array.from({ length: mergedCount }, (_, index) => {
    const child = resultChildren[index] ?? null;
    const existing =
      existingCalls[index] && typeof existingCalls[index] === 'object'
        ? { ...(existingCalls[index] as Record<string, unknown>) }
        : {};
    const existingArgs =
      existing.arguments && typeof existing.arguments === 'object'
        ? { ...(existing.arguments as Record<string, unknown>) }
        : existing.parameters && typeof existing.parameters === 'object'
          ? { ...(existing.parameters as Record<string, unknown>) }
          : {};

    const hasTopLevelApproval =
      typeof existing.x_aglit_ai_approval_request === 'string' &&
      existing.x_aglit_ai_approval_request.trim().length > 0;
    const hasArgumentsApproval =
      typeof existingArgs.x_aglit_ai_approval_request === 'string' &&
      existingArgs.x_aglit_ai_approval_request.trim().length > 0;

    if (!child) {
      return {
        ...existing,
        arguments: existingArgs,
      };
    }

    return {
      ...existing,
      name:
        (typeof existing.name === 'string' && existing.name.trim().length > 0
          ? existing.name.trim()
          : typeof existing.toolName === 'string' && existing.toolName.trim().length > 0
            ? existing.toolName.trim()
            : child.toolName) ?? child.toolName,
      ...(child.toolExecutionId &&
      !(typeof existing.callId === 'string' && existing.callId.trim().length > 0)
        ? { callId: child.toolExecutionId }
        : {}),
      ...(child.displayName &&
      !(typeof existing.displayName === 'string' && existing.displayName.trim().length > 0)
        ? { displayName: child.displayName }
        : {}),
      ...(child.resolvedToolId &&
      !(typeof existing.resolvedToolId === 'string' && existing.resolvedToolId.trim().length > 0)
        ? { resolvedToolId: child.resolvedToolId }
        : {}),
      ...(child.actionLabel &&
      !(typeof existing.actionLabel === 'string' && existing.actionLabel.trim().length > 0)
        ? { actionLabel: child.actionLabel }
        : {}),
      ...(child.appIcon &&
      !(typeof existing.appIcon === 'string' && existing.appIcon.trim().length > 0)
        ? { appIcon: child.appIcon }
        : {}),
      ...(child.appId && !(typeof existing.appId === 'string' && existing.appId.trim().length > 0)
        ? { appId: child.appId }
        : {}),
      ...(child.approvalRequest && !hasTopLevelApproval && !hasArgumentsApproval
        ? { x_aglit_ai_approval_request: child.approvalRequest }
        : {}),
      arguments: existingArgs,
    };
  });

  const nextArgs: Record<string, any> = {
    ...baseArgs,
    action:
      typeof baseArgs.action === 'string' && baseArgs.action.trim().length > 0
        ? baseArgs.action
        : 'execute_tools',
    calls: mergedCalls,
  };
  delete nextArgs.tools;
  return nextArgs;
};

const buildPausedActionFromPendingExecution = ({
  execution,
  agentId,
  sessionId,
}: {
  execution: ToolExecutionRecord;
  agentId: string;
  sessionId: string;
}): SessionPausedAction | null => {
  if (!execution.id || !isPendingApprovalExecution(execution)) {
    return null;
  }

  const metadata = (execution.metadata ?? {}) as Record<string, unknown>;
  const rawPresentation = execution.presentation;
  const resolvedToolId =
    (typeof rawPresentation?.resolvedToolId === 'string' &&
    rawPresentation.resolvedToolId.trim().length > 0
      ? rawPresentation.resolvedToolId.trim()
      : null) ??
    (typeof metadata.resolvedToolId === 'string' && metadata.resolvedToolId.trim().length > 0
      ? metadata.resolvedToolId.trim()
      : null) ??
    (typeof execution.toolId === 'string' && execution.toolId.trim().length > 0
      ? execution.toolId.trim()
      : null) ??
    (typeof execution.toolName === 'string' && execution.toolName.trim().length > 0
      ? execution.toolName.trim()
      : null) ??
    'tool';
  const displayName =
    (typeof rawPresentation?.displayName === 'string' &&
    rawPresentation.displayName.trim().length > 0
      ? rawPresentation.displayName.trim()
      : null) ??
    (typeof metadata.displayName === 'string' && metadata.displayName.trim().length > 0
      ? metadata.displayName.trim()
      : null) ??
    (typeof execution.displayName === 'string' && execution.displayName.trim().length > 0
      ? execution.displayName.trim()
      : null) ??
    resolvedToolId;
  const executionPresentation = createToolPresentation({
    toolName: execution.toolName,
    resolvedToolId,
    displayName,
    actionLabel:
      typeof rawPresentation?.actionLabel === 'string'
        ? rawPresentation.actionLabel
        : typeof metadata.actionLabel === 'string'
          ? metadata.actionLabel
          : undefined,
    appIcon:
      typeof rawPresentation?.appIcon === 'string'
        ? rawPresentation.appIcon
        : typeof metadata.appIcon === 'string'
          ? metadata.appIcon
          : undefined,
    appId:
      typeof rawPresentation?.appId === 'string'
        ? rawPresentation.appId
        : typeof metadata.appId === 'string'
          ? metadata.appId
          : undefined,
  });
  const message =
    typeof execution.result === 'string' && execution.result.trim().length > 0
      ? execution.result.trim()
      : undefined;
  const toolName =
    typeof execution.toolName === 'string' && execution.toolName.trim().length > 0
      ? execution.toolName.trim()
      : resolvedToolId || 'tool';
  const pendingArguments = buildExecuteToolsPendingArguments(execution, toolName);
  const approvalRequest =
    typeof pendingArguments?.x_aglit_ai_approval_request === 'string'
      ? pendingArguments.x_aglit_ai_approval_request
      : undefined;

  return {
    id: execution.id,
    type: 'tool',
    status: 'pending',
    createdAt: ensureDate(execution.timestamp),
    agentId,
    sessionId,
    tool: {
      name: toolName,
      presentation: executionPresentation,
      arguments: pendingArguments,
      metadata: {
        ...metadata,
        resolvedToolId,
      },
    },
    streamId:
      typeof metadata.streamId === 'string' && metadata.streamId.trim().length > 0
        ? metadata.streamId.trim()
        : undefined,
    appId:
      executionPresentation.appId ??
      (typeof metadata.appId === 'string' ? metadata.appId : undefined),
    appName: typeof metadata.appName === 'string' ? metadata.appName : undefined,
    windowId: typeof metadata.windowId === 'string' ? metadata.windowId : undefined,
    tabId:
      typeof metadata.tabId === 'string'
        ? metadata.tabId
        : typeof metadata.tabId === 'number' && Number.isFinite(metadata.tabId)
          ? String(Math.trunc(metadata.tabId))
          : undefined,
    tabName: typeof metadata.tabName === 'string' ? metadata.tabName : undefined,
    windowName: typeof metadata.windowName === 'string' ? metadata.windowName : undefined,
    appIcon:
      executionPresentation.appIcon ??
      (typeof metadata.appIcon === 'string' ? metadata.appIcon : undefined),
    message,
    approvalRequest,
  };
};

const sanitizeBugReportPayload = (value: unknown): SessionBugReport[] | undefined => {
  const result = sanitizeBugReports(value, { required: false });
  if (result.error) {
    console.warn('[ChatDialogController] Ignoring malformed bug payload:', result.error);
    return undefined;
  }
  return result.bugs;
};

const extractCanonicalToolName = (execution: ToolExecutionRecord): string => {
  const resolvedId =
    typeof execution.presentation?.resolvedToolId === 'string'
      ? execution.presentation.resolvedToolId.trim()
      : '';
  const rawName = typeof execution.toolName === 'string' ? execution.toolName.trim() : '';
  const source = resolvedId || rawName;
  if (!source) {
    return '';
  }
  const parts = source.split('__');
  const candidate = parts[parts.length - 1] || source;
  return candidate.toLowerCase();
};

const getTimestampBucketSeconds = (execution: ToolExecutionRecord): number => {
  const date =
    execution.timestamp instanceof Date
      ? execution.timestamp
      : new Date(execution.timestamp ?? Date.now());
  const time = date.getTime();
  if (Number.isNaN(time)) {
    return Math.floor(Date.now() / 1000);
  }
  return Math.floor(time / 1000);
};

const getCanonicalToolKey = (
  execution: ToolExecutionRecord
): { key: string; canonical: string; timestampSeconds: number } => {
  const canonicalName = extractCanonicalToolName(execution);
  const timestampSeconds = getTimestampBucketSeconds(execution);

  if (canonicalName) {
    return {
      key: `${canonicalName}|${timestampSeconds}`,
      canonical: canonicalName,
      timestampSeconds,
    };
  }

  const idCandidate = typeof execution.id === 'string' ? execution.id.trim().toLowerCase() : '';
  const fallback = idCandidate || 'unknown';
  return {
    key: `${fallback}|${timestampSeconds}`,
    canonical: fallback,
    timestampSeconds,
  };
};

const pickPreferredExecution = (
  existing: ToolExecutionRecord,
  candidate: ToolExecutionRecord
): ToolExecutionRecord => {
  const existingIsMcp = isMcpToolExecution(existing);
  const candidateIsMcp = isMcpToolExecution(candidate);
  if (existingIsMcp !== candidateIsMcp) {
    return candidateIsMcp ? existing : candidate;
  }

  const existingHasResult = hasMeaningfulResult(existing);
  const candidateHasResult = hasMeaningfulResult(candidate);
  if (existingHasResult !== candidateHasResult) {
    return candidateHasResult ? candidate : existing;
  }

  const existingCompleted = existing.approvalStatus && existing.approvalStatus !== 'pending';
  const candidateCompleted = candidate.approvalStatus && candidate.approvalStatus !== 'pending';
  if (existingCompleted !== candidateCompleted) {
    return candidateCompleted ? candidate : existing;
  }

  const candidateIsPlaceholder = isPlaceholderResult(candidate.result);
  const existingIsPlaceholder = isPlaceholderResult(existing.result);
  if (existingIsPlaceholder !== candidateIsPlaceholder) {
    return candidateIsPlaceholder ? existing : candidate;
  }

  const existingIsPending = existing.approvalStatus === 'pending';
  const candidateIsPending = candidate.approvalStatus === 'pending';
  if (existingIsPending !== candidateIsPending) {
    return candidateIsPending ? existing : candidate;
  }

  return candidate;
};

export const dedupeToolExecutions = (
  executions: ToolExecutionRecord[] | undefined,
  _provider?: string
): ToolExecutionRecord[] => {
  if (!executions || executions.length === 0) {
    return [];
  }

  const keyIndexMap = new Map<string, number>();
  const canonicalMap = new Map<
    string,
    { index: number; timestampSeconds: number; isMcp: boolean }
  >();
  const keepIndices = new Set<number>();

  executions.forEach((execution, index) => {
    const { key, canonical, timestampSeconds } = getCanonicalToolKey(execution);
    const isMcp = isMcpToolExecution(execution);

    if (isMcp) {
      const existingCanonical = canonicalMap.get(canonical);
      if (existingCanonical && !existingCanonical.isMcp) {
        const diff = Math.abs(timestampSeconds - existingCanonical.timestampSeconds);
        if (diff <= 3) {
          return;
        }
      }
    }

    const existingIndex = keyIndexMap.get(key);
    if (existingIndex === undefined) {
      keyIndexMap.set(key, index);
      keepIndices.add(index);
      canonicalMap.set(canonical, { index, timestampSeconds, isMcp });
      return;
    }

    const preferred = pickPreferredExecution(executions[existingIndex], execution);
    if (preferred === execution) {
      keepIndices.delete(existingIndex);
      keepIndices.add(index);
      keyIndexMap.set(key, index);
      canonicalMap.set(canonical, {
        index,
        timestampSeconds,
        isMcp: isMcpToolExecution(preferred),
      });
    }
  });

  return executions
    .filter((_, index) => keepIndices.has(index))
    .map(execution => sanitizeExecutionResult(execution));
};

export const dedupeSessionToolExecutions = (session: SessionConversation): SessionConversation => {
  const originalExecutions = session.toolExecutions ?? [];
  const deduped = dedupeToolExecutions(
    originalExecutions,
    session.sessionContext?.providerSettings?.chatProvider ?? 'unknown'
  );
  if (
    deduped.length === originalExecutions.length &&
    deduped.every((execution, index) => execution === originalExecutions[index])
  ) {
    return session;
  }

  return {
    ...session,
    toolExecutions: deduped,
  };
};

type SessionEvent =
  | {
      kind: 'message';
      timestamp: Date;
      message: SessionMessage;
    }
  | {
      kind: 'tool_start';
      timestamp: Date;
      payload: ToolStreamPayload;
    }
  | {
      kind: 'tool_complete';
      timestamp: Date;
      payload: ToolStreamPayload;
      phase: 'complete' | 'error';
      result?: unknown;
      errorText?: string;
    }
  | {
      kind: 'tool_snapshot';
      timestamp: Date;
      record: ToolExecutionRecord;
    }
  | {
      kind: 'stream';
      timestamp: Date;
      appId: string;
      eventType: string;
      data: any;
    };

type SessionContextSnapshot = {
  sessionId: string;
  agentId: string;
  agentName: string;
  sessionPath: string;
  startTime: Date;
  sessionContext?: SessionConversation['sessionContext'];
  title?: string;
  liveStreamSnapshots?: Record<string, LiveStream>;
};

type SessionHistoryPaginationState = {
  loadedMessages: number;
  loadedToolExecutions: number;
  totalMessages: number;
  totalToolExecutions: number;
  hasOlderMessages: boolean;
  hasOlderToolExecutions: boolean;
  loadingOlder: boolean;
};

const defaultHistoryPaginationState = (): SessionHistoryPaginationState => ({
  loadedMessages: 0,
  loadedToolExecutions: 0,
  totalMessages: 0,
  totalToolExecutions: 0,
  hasOlderMessages: false,
  hasOlderToolExecutions: false,
  loadingOlder: false,
});

export const hasConversationHistoryPaginationMetadata = (
  conversation?: SessionConversation | null
): boolean => {
  const context = conversation?.sessionContext;
  if (!context) {
    return false;
  }

  return (
    typeof context.totalMessages === 'number' ||
    typeof context.loadedMessageCount === 'number' ||
    typeof context.hasOlderMessages === 'boolean' ||
    typeof context.nextMessageOffset === 'number' ||
    typeof context.totalToolCalls === 'number' ||
    typeof context.loadedToolExecutionCount === 'number' ||
    typeof context.hasOlderToolExecutions === 'boolean' ||
    typeof context.nextToolExecutionOffset === 'number'
  );
};

export const isConversationHistoryFullyHydrated = (
  conversation?: SessionConversation | null
): boolean => {
  if (!conversation || !hasConversationHistoryPaginationMetadata(conversation)) {
    return false;
  }

  const context = conversation.sessionContext ?? {};
  const totalMessages =
    typeof context.totalMessages === 'number' && Number.isFinite(context.totalMessages)
      ? Math.max(0, Math.trunc(context.totalMessages))
      : (conversation.messages?.length ?? 0);
  const loadedMessages =
    typeof context.nextMessageOffset === 'number' && Number.isFinite(context.nextMessageOffset)
      ? Math.max(0, Math.trunc(context.nextMessageOffset))
      : typeof context.loadedMessageCount === 'number' &&
          Number.isFinite(context.loadedMessageCount)
        ? Math.max(0, Math.trunc(context.loadedMessageCount))
        : (conversation.messages?.length ?? 0);
  const totalToolExecutions =
    typeof context.totalToolCalls === 'number' && Number.isFinite(context.totalToolCalls)
      ? Math.max(0, Math.trunc(context.totalToolCalls))
      : (conversation.toolExecutions?.length ?? 0);
  const loadedToolExecutions =
    typeof context.nextToolExecutionOffset === 'number' &&
    Number.isFinite(context.nextToolExecutionOffset)
      ? Math.max(0, Math.trunc(context.nextToolExecutionOffset))
      : typeof context.loadedToolExecutionCount === 'number' &&
          Number.isFinite(context.loadedToolExecutionCount)
        ? Math.max(0, Math.trunc(context.loadedToolExecutionCount))
        : (conversation.toolExecutions?.length ?? 0);

  const hasOlderMessages =
    typeof context.hasOlderMessages === 'boolean'
      ? context.hasOlderMessages
      : loadedMessages < totalMessages;
  const hasOlderToolExecutions =
    typeof context.hasOlderToolExecutions === 'boolean'
      ? context.hasOlderToolExecutions
      : loadedToolExecutions < totalToolExecutions;

  return !hasOlderMessages && !hasOlderToolExecutions;
};

const getConversationHistoryHydrationSignature = (
  conversation?: SessionConversation | null
): string => {
  if (!conversation) {
    return 'none';
  }

  const context = conversation.sessionContext ?? {};
  const totalMessages =
    typeof context.totalMessages === 'number' && Number.isFinite(context.totalMessages)
      ? Math.max(0, Math.trunc(context.totalMessages))
      : (conversation.messages?.length ?? 0);
  const loadedMessages =
    typeof context.nextMessageOffset === 'number' && Number.isFinite(context.nextMessageOffset)
      ? Math.max(0, Math.trunc(context.nextMessageOffset))
      : typeof context.loadedMessageCount === 'number' &&
          Number.isFinite(context.loadedMessageCount)
        ? Math.max(0, Math.trunc(context.loadedMessageCount))
        : (conversation.messages?.length ?? 0);
  const totalToolExecutions =
    typeof context.totalToolCalls === 'number' && Number.isFinite(context.totalToolCalls)
      ? Math.max(0, Math.trunc(context.totalToolCalls))
      : (conversation.toolExecutions?.length ?? 0);
  const loadedToolExecutions =
    typeof context.nextToolExecutionOffset === 'number' &&
    Number.isFinite(context.nextToolExecutionOffset)
      ? Math.max(0, Math.trunc(context.nextToolExecutionOffset))
      : typeof context.loadedToolExecutionCount === 'number' &&
          Number.isFinite(context.loadedToolExecutionCount)
        ? Math.max(0, Math.trunc(context.loadedToolExecutionCount))
        : (conversation.toolExecutions?.length ?? 0);
  const hasOlderMessages =
    typeof context.hasOlderMessages === 'boolean'
      ? context.hasOlderMessages
      : loadedMessages < totalMessages;
  const hasOlderToolExecutions =
    typeof context.hasOlderToolExecutions === 'boolean'
      ? context.hasOlderToolExecutions
      : loadedToolExecutions < totalToolExecutions;

  return [
    loadedMessages,
    totalMessages,
    hasOlderMessages ? '1' : '0',
    loadedToolExecutions,
    totalToolExecutions,
    hasOlderToolExecutions ? '1' : '0',
  ].join(':');
};

export const getUnprocessedSessionEventStartIndex = (
  totalBufferedEvents: number,
  currentCursor: number,
  processedCursor: number
): number => {
  const normalizedTotal = Math.max(0, Math.trunc(totalBufferedEvents));
  const normalizedCurrentCursor = Math.max(0, Math.trunc(currentCursor));
  const normalizedProcessedCursor = Math.max(0, Math.trunc(processedCursor));

  if (normalizedProcessedCursor >= normalizedCurrentCursor) {
    return normalizedTotal;
  }

  const unprocessedCount = normalizedCurrentCursor - normalizedProcessedCursor;
  return Math.max(0, normalizedTotal - unprocessedCount);
};

const stripConversationSnapshots = (conversation: SessionConversation): SessionConversation => {
  const { liveStreamSnapshots: _liveStreamSnapshots, ...rest } = conversation;
  return rest as SessionConversation;
};

const ensureDate = (value: Date | string | number): Date => {
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === 'number') {
    return new Date(value);
  }
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date();
};

const resolveTimestampMs = (value: unknown): number => {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : Number.NaN;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : Number.NaN;
  }
  return Number.NaN;
};

const resolveLatestAssistantFinalMessageMs = (messages: SessionMessage[]): number | null => {
  let latestMs: number | null = null;
  messages.forEach(message => {
    if (!message || message.role !== 'assistant') {
      return;
    }
    const metadata = asRecord(message.metadata);
    const isFinalMessage =
      message.messageType === 'message' || metadata?.fromRespondToUserTool === true;
    if (!isFinalMessage) {
      return;
    }
    const timestampMs = resolveTimestampMs(message.timestamp);
    if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
      return;
    }
    if (latestMs === null || timestampMs > latestMs) {
      latestMs = timestampMs;
    }
  });
  return latestMs;
};

const SYSTEM_TOOL_NAME = 'p1_system';

const normalizeExecutingToolRecord = ({
  execution,
  nowMs,
  latestAssistantFinalMessageMs,
  awaitingUserMessage,
  forceComplete = false,
}: {
  execution: ToolExecutionRecord;
  nowMs: number;
  latestAssistantFinalMessageMs: number | null;
  awaitingUserMessage: boolean;
  forceComplete?: boolean;
}): ToolExecutionRecord => {
  const executionStatus = execution.toolExecutionContext?.status;
  const metadata = asRecord(execution.metadata);
  const metadataExecuting = metadata?.isExecuting === true;
  const isExecuting = executionStatus === 'executing' || metadataExecuting;
  if (!isExecuting) {
    return execution;
  }

  const args = asRecord(execution.arguments);
  const actionFromArgs = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : '';
  const actionFromMetadata =
    typeof metadata?.action === 'string' ? metadata.action.trim().toLowerCase() : '';
  const action = actionFromArgs || actionFromMetadata;
  const isSystemTool = execution.toolName === SYSTEM_TOOL_NAME;
  const isFinalizationSystemAction =
    isSystemTool &&
    (action === 'wait_for_message' ||
      action === 'request_clarification' ||
      action === 'respond_to_user');
  const hiddenFromConversation =
    metadata?.hiddenFromConversation === true || metadata?.hidden_from_conversation === true;
  const pendingByMetadata =
    typeof metadata?.approvalStatus === 'string' &&
    metadata.approvalStatus.trim().toLowerCase() === 'pending';
  const isPendingApproval = execution.approvalStatus === 'pending' || pendingByMetadata;
  const timestampMs = resolveTimestampMs(execution.timestamp);
  const startedBeforeFinalMessage =
    latestAssistantFinalMessageMs !== null &&
    (Number.isFinite(timestampMs)
      ? timestampMs <= latestAssistantFinalMessageMs
      : latestAssistantFinalMessageMs > 0);
  const isStale =
    Number.isFinite(timestampMs) && timestampMs > 0
      ? nowMs - timestampMs >= EXECUTING_TOOL_ACTIVE_GRACE_MS
      : true;
  const shouldClearExecuting =
    forceComplete ||
    awaitingUserMessage ||
    hiddenFromConversation ||
    isPendingApproval ||
    isFinalizationSystemAction ||
    startedBeforeFinalMessage ||
    isStale;
  if (!shouldClearExecuting) {
    return execution;
  }

  const nextMetadata: Record<string, unknown> = {
    ...(metadata ?? {}),
    isExecuting: false,
  };

  let nextStatus = executionStatus;
  if (isPendingApproval) {
    nextStatus = 'pending';
  } else if (executionStatus === 'executing') {
    nextStatus = 'completed';
  }

  const nextToolExecutionContext =
    nextStatus && nextStatus !== executionStatus
      ? ({
          ...(execution.toolExecutionContext ?? {}),
          status: nextStatus,
        } as ToolExecutionRecord['toolExecutionContext'])
      : execution.toolExecutionContext;

  return {
    ...execution,
    metadata: nextMetadata,
    ...(nextToolExecutionContext ? { toolExecutionContext: nextToolExecutionContext } : {}),
  };
};

const normalizeConversationToolExecutions = ({
  toolExecutions,
  messages,
  awaitingUserMessage,
  forceComplete = false,
}: {
  toolExecutions: ToolExecutionRecord[];
  messages: SessionMessage[];
  awaitingUserMessage: boolean;
  forceComplete?: boolean;
}): ToolExecutionRecord[] => {
  const nowMs = Date.now();
  const latestAssistantFinalMessageMs = resolveLatestAssistantFinalMessageMs(messages);
  return toolExecutions.map(execution =>
    normalizeExecutingToolRecord({
      execution,
      nowMs,
      latestAssistantFinalMessageMs,
      awaitingUserMessage,
      forceComplete,
    })
  );
};

const normalizeSessionEvent = (event: SessionEvent): SessionEvent => {
  if (event.kind === 'message') {
    const resolvedTimestamp = ensureDate(event.message.timestamp ?? event.timestamp);
    return {
      ...event,
      timestamp: resolvedTimestamp,
      message: {
        ...event.message,
        timestamp: resolvedTimestamp,
      },
    };
  }
  return {
    ...event,
    timestamp: ensureDate(event.timestamp),
  };
};

const insertSessionEventByTimestamp = (
  events: SessionEvent[],
  event: SessionEvent
): SessionEvent[] => {
  const normalizedEvent = normalizeSessionEvent(event);
  if (events.length === 0) {
    return [normalizedEvent];
  }

  const nextTime = normalizedEvent.timestamp.getTime();
  const lastTime = events[events.length - 1]?.timestamp?.getTime();
  if (Number.isFinite(lastTime) && lastTime <= nextTime) {
    return [...events, normalizedEvent];
  }

  let insertAt = 0;
  for (let idx = events.length - 1; idx >= 0; idx -= 1) {
    const existingTime = events[idx]?.timestamp?.getTime();
    if (!Number.isFinite(existingTime) || existingTime <= nextTime) {
      insertAt = idx + 1;
      break;
    }
  }

  return [...events.slice(0, insertAt), normalizedEvent, ...events.slice(insertAt)];
};

const insertMessageByTimestamp = (
  messages: SessionMessage[],
  message: SessionMessage
): SessionMessage[] => {
  const normalizedMessage = {
    ...message,
    timestamp: ensureDate(message.timestamp ?? Date.now()),
  };
  if (messages.length === 0) {
    return [normalizedMessage];
  }

  const nextTime = normalizedMessage.timestamp.getTime();
  const lastTime = ensureDate(messages[messages.length - 1]?.timestamp ?? 0).getTime();
  if (lastTime <= nextTime) {
    return [...messages, normalizedMessage];
  }

  let insertAt = 0;
  for (let idx = messages.length - 1; idx >= 0; idx -= 1) {
    const existingTime = ensureDate(messages[idx]?.timestamp ?? 0).getTime();
    if (existingTime <= nextTime) {
      insertAt = idx + 1;
      break;
    }
  }

  return [...messages.slice(0, insertAt), normalizedMessage, ...messages.slice(insertAt)];
};

const isConversationMessageHidden = (message: SessionMessage | undefined | null): boolean => {
  if (!message) {
    return false;
  }
  return message.hidden === true;
};

const conversationToEvents = (conversation: SessionConversation): SessionEvent[] => {
  const events: SessionEvent[] = [];
  (conversation.messages ?? []).forEach(message => {
    if (isConversationMessageHidden(message)) {
      return;
    }
    events.push({
      kind: 'message',
      timestamp: ensureDate(message.timestamp),
      message: {
        ...message,
        timestamp: ensureDate(message.timestamp),
      },
    });
  });

  (conversation.toolExecutions ?? []).forEach(record => {
    events.push({
      kind: 'tool_snapshot',
      timestamp: ensureDate(record.timestamp),
      record: {
        ...record,
        timestamp: ensureDate(record.timestamp),
      },
    });
  });

  return events.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
};

const CLIENT_MESSAGE_ID_KEY = '__clientMessageId';

const ensureClientMessageId = (message: SessionMessage): string => {
  // Check official clientMessageId field first
  if (message.clientMessageId && message.clientMessageId.length > 0) {
    return message.clientMessageId;
  }
  // Fall back to legacy hidden property
  const existing = (message as any)[CLIENT_MESSAGE_ID_KEY];
  if (typeof existing === 'string' && existing.length > 0) {
    return existing;
  }
  const id = `client-msg:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
  (message as any)[CLIENT_MESSAGE_ID_KEY] = id;
  // Also set the official field for new messages
  message.clientMessageId = id;
  return id;
};

const isQueuedUserMessage = (message: SessionMessage): boolean => {
  if (message.role !== 'user') {
    return false;
  }
  if (message.status === 'queued') {
    return true;
  }
  const source = message.metadata?.source;
  return typeof source === 'string' && source === 'queued_user_message';
};

const hasRecentQueuedUserMessage = (
  conversation: SessionConversation | null,
  text: string,
  now: number
): boolean => {
  if (!conversation?.messages?.length) {
    return false;
  }
  return conversation.messages.some(message => {
    if (!isQueuedUserMessage(message)) {
      return false;
    }
    if (typeof message.content !== 'string' || message.content.trim() !== text) {
      return false;
    }
    const timestamp = new Date(message.timestamp).getTime();
    if (!Number.isFinite(timestamp)) {
      return false;
    }
    return Math.abs(now - timestamp) < QUEUED_MESSAGE_DEDUPE_WINDOW_MS;
  });
};

const buildMessageSignature = (message: SessionMessage): string => {
  const content = typeof message.content === 'string' ? message.content.trim() : '';
  return `${message.role}:${content}`;
};

const serializeEvent = (event: StreamEvent): string | null => {
  try {
    return JSON.stringify(event);
  } catch {
    return null;
  }
};

const deriveToolExecutionId = (sessionId: string, payload: Partial<ToolStreamPayload>): string => {
  // Standardized: use payload.id as the canonical tool execution ID
  if (typeof payload.id === 'string' && payload.id.trim()) {
    return payload.id.trim();
  }
  // Generate a unique ID if none provided (should not happen with properly formed payloads)
  return `${sessionId}:tool:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
};

const buildConversationFromEvents = (
  context: SessionContextSnapshot,
  events: SessionEvent[]
): SessionConversation => {
  const messages: SessionMessage[] = [];
  const toolExecutions: ToolExecutionRecord[] = [];
  const toolStarts: Map<string, ToolStreamPayload> = new Map();
  let lastActivity = context.startTime;
  let title = context.title ?? '';

  events.forEach(event => {
    if (event.timestamp > lastActivity) {
      lastActivity = event.timestamp;
    }

    switch (event.kind) {
      case 'message': {
        messages.push(event.message);
        if (!title && event.message.role === 'user') {
          const trimmed = event.message.content.trim();
          if (trimmed.length > 0) {
            title = trimmed.slice(0, 60);
          }
        }
        break;
      }
      case 'tool_start': {
        if (event.payload) {
          const executionId = deriveToolExecutionId(context.sessionId, event.payload);
          const existingMetadata =
            (event.payload.metadata as Record<string, unknown> | null | undefined) ?? {};
          const normalizedPayload: ToolStreamPayload = {
            ...event.payload,
            id: executionId,
            metadata: {
              ...existingMetadata,
              isExecuting: true,
            },
            timestamp: event.timestamp,
          };
          toolStarts.set(executionId, normalizedPayload);
        }
        break;
      }
      case 'tool_complete': {
        // Standardized: use payload.id as the canonical tool execution ID
        const executionId = deriveToolExecutionId(context.sessionId, event.payload ?? {});

        // Remove from pending starts if matched
        if (toolStarts.has(executionId)) {
          toolStarts.delete(executionId);
        }

        const resultRecord =
          event.result && typeof event.result === 'object' && !Array.isArray(event.result)
            ? (event.result as Record<string, unknown>)
            : null;
        const resultIsErrorFlag =
          resultRecord && typeof resultRecord['isError'] === 'boolean'
            ? (resultRecord['isError'] as boolean)
            : false;
        const isResultError =
          event.phase === 'error' || Boolean(event.errorText) || resultIsErrorFlag;

        const toolName =
          (event.payload?.toolName as string) || (event.payload?.name as string) || 'tool';
        const payloadMetadata = (event.payload?.metadata as Record<string, any>) ?? {};
        const resultMetadata =
          resultRecord &&
          typeof resultRecord.metadata === 'object' &&
          !Array.isArray(resultRecord.metadata)
            ? (resultRecord.metadata as Record<string, unknown>)
            : null;
        const resultMeta =
          resultRecord &&
          typeof resultRecord._meta === 'object' &&
          !Array.isArray(resultRecord._meta)
            ? (resultRecord._meta as Record<string, unknown>)
            : null;
        const presentation = createToolPresentation({
          toolName,
          resolvedToolId:
            payloadMetadata.resolvedToolId ??
            payloadMetadata.toolId ??
            resultMetadata?.resolvedToolId ??
            resultMeta?.resolvedToolId ??
            toolName,
          displayName:
            (event.payload?.displayName as string) ??
            (payloadMetadata.displayName as string) ??
            (resultMetadata?.displayName as string) ??
            (resultMeta?.displayName as string) ??
            toolName,
          actionLabel:
            (payloadMetadata.actionLabel as string) ??
            (resultMetadata?.actionLabel as string) ??
            (resultMeta?.actionLabel as string),
          appIcon:
            (payloadMetadata.appIcon as string) ??
            (resultMetadata?.appIcon as string) ??
            (resultMeta?.appIcon as string),
          appId:
            (payloadMetadata.appId as string) ??
            (resultMetadata?.appId as string) ??
            (resultMeta?.appId as string),
        });
        const baseRecord: ToolExecutionRecord = {
          id: executionId,
          toolName,
          displayName: presentation.displayName,
          presentation,
          arguments: (event.payload?.arguments as Record<string, any>) ?? {},
          result: event.result ?? null,
          isError: isResultError,
          timestamp: event.timestamp,
          filePath: '',
          metadata: payloadMetadata,
          requiresApproval:
            event.payload?.requiresApproval === true ||
            (event.payload?.metadata?.requiresApproval as boolean) === true,
          approvalStatus:
            event.payload?.requiresApproval === true
              ? event.phase === 'error'
                ? 'rejected'
                : 'approved'
              : undefined,
        };
        if (event.errorText) {
          baseRecord.metadata = {
            ...(baseRecord.metadata ?? {}),
            errorText: event.errorText,
          };
        }
        baseRecord.metadata = {
          ...(baseRecord.metadata ?? {}),
          isExecuting: false,
        };
        if (resultRecord?._meta) {
          (baseRecord as ToolExecutionRecord & { _meta?: unknown })._meta = resultRecord._meta;
        }
        toolExecutions.push(baseRecord);

        // Handle auto-open URLs (e.g., OAuth flows)
        try {
          const resultData =
            event.result && typeof event.result === 'object' && !Array.isArray(event.result)
              ? (event.result as Record<string, unknown>)
              : null;

          // Check for autoOpenUrl in _meta
          const autoOpenUrl =
            resultData?._meta &&
            typeof resultData._meta === 'object' &&
            'autoOpenUrl' in resultData._meta &&
            typeof resultData._meta.autoOpenUrl === 'string'
              ? resultData._meta.autoOpenUrl
              : null;

          if (autoOpenUrl) {
            if (!openExternalUrl(autoOpenUrl)) {
              window.open(autoOpenUrl, '_blank', 'noopener,noreferrer');
            }
          } else {
            // Also check content array for resource items with autoOpen flag
            const content = Array.isArray(resultData?.content) ? resultData.content : [];
            for (const item of content) {
              if (
                item &&
                typeof item === 'object' &&
                'type' in item &&
                item.type === 'resource' &&
                'resource' in item &&
                item.resource &&
                typeof item.resource === 'object' &&
                'uri' in item.resource &&
                typeof item.resource.uri === 'string'
              ) {
                const itemMeta =
                  '_meta' in item && item._meta && typeof item._meta === 'object'
                    ? item._meta
                    : null;
                const shouldAutoOpen =
                  itemMeta && 'autoOpen' in itemMeta && itemMeta.autoOpen === true;

                if (shouldAutoOpen) {
                  if (!openExternalUrl(item.resource.uri)) {
                    window.open(item.resource.uri, '_blank', 'noopener,noreferrer');
                  }
                }
              }
            }
          }
        } catch (autoOpenError) {
          console.error('❌ [ChatDialogController] Error handling auto-open URL:', autoOpenError);
        }

        break;
      }
      case 'tool_snapshot': {
        toolExecutions.push(event.record);
        break;
      }
      case 'stream': {
        // Streams are handled separately for live visualization; no direct mutation
        break;
      }
      default:
        break;
    }
  });

  // Any tools still in `toolStarts` are pending approval/execution
  toolStarts.forEach((payload, id) => {
    const toolName = (payload.toolName as string) || (payload.name as string) || 'tool';
    const approvalSignal = resolveToolApprovalSignal(payload);
    const isPendingApproval = approvalSignal?.isPendingApproval === true;
    const requiresApproval =
      approvalSignal?.requiresApproval === true ||
      payload.requiresApproval === true ||
      (payload.metadata?.requiresApproval as boolean) === true;
    const pendingRecord: ToolExecutionRecord = {
      id,
      toolName,
      displayName:
        (payload.displayName as string) || (payload.metadata?.displayName as string) || toolName,
      presentation: createToolPresentation({
        toolName,
        resolvedToolId:
          (payload.metadata?.resolvedToolId as string) ||
          (payload.metadata?.toolId as string) ||
          toolName,
        displayName:
          (payload.displayName as string) || (payload.metadata?.displayName as string) || toolName,
        actionLabel: payload.metadata?.actionLabel,
        appIcon: payload.metadata?.appIcon,
        appId: payload.metadata?.appId,
      }),
      arguments: (payload.arguments as Record<string, any>) ?? {},
      result: null,
      isError: false,
      timestamp: ensureDate(
        (payload.timestamp as Date | string | number | undefined) ?? lastActivity
      ),
      filePath: '',
      metadata: {
        ...(((payload.metadata as Record<string, any>) ?? {}) as Record<string, any>),
        isExecuting: true,
      },
      requiresApproval,
      approvalStatus: isPendingApproval ? 'pending' : undefined,
    };
    toolExecutions.push(pendingRecord);
  });

  const awaitingUserMessage = context.sessionContext?.awaitingUserMessage === true;
  const normalizedToolExecutions = normalizeConversationToolExecutions({
    toolExecutions,
    messages,
    awaitingUserMessage,
  });

  const hasPendingApproval = normalizedToolExecutions.some(
    record => record.requiresApproval && record.approvalStatus === 'pending'
  );

  const sessionContext: SessionConversation['sessionContext'] = {
    ...context.sessionContext,
    totalToolCalls: normalizedToolExecutions.length,
    hasPendingApproval,
  };

  const displayTitle =
    title && title.trim().length > 0 ? title.trim() : (context.title ?? 'Session');

  return {
    id: context.sessionId,
    agentId: context.agentId,
    agentName: context.agentName,
    sessionPath: context.sessionPath,
    startTime: context.startTime,
    lastActivity,
    title: displayTitle,
    messages,
    toolExecutions: normalizedToolExecutions,
    pausedAction: null,
    sessionContext,
  };
};

/**
 * Validate and normalize a LiveStream snapshot.
 * Pass-through function - backend sends LiveStream with frames[].
 */
const snapshotToLiveStreamEvent = (
  snapshot: LiveStream,
  sessionId: string,
  agentId: string,
  options?: { assumeFinalized?: boolean }
): LiveStream | null => {
  // Validate required fields
  if (!snapshot.appId || !snapshot.appName) {
    debugLogToMain(
      'snapshotToLiveStreamEvent: missing app identity',
      {
        sessionId,
        agentId,
        streamId: snapshot.streamId,
        appId: snapshot.appId,
        appName: snapshot.appName,
        windowId: snapshot.windowId,
      },
      'warn'
    );
    return null;
  }

  // Note: Don't require frames to exist - they arrive via SSE events after initial hydration

  // streamId must be windowId - never generate random IDs
  const streamId =
    (typeof snapshot.streamId === 'string' && snapshot.streamId.trim().length > 0
      ? snapshot.streamId.trim()
      : null) ??
    (typeof snapshot.windowId === 'string' && snapshot.windowId.trim().length > 0
      ? snapshot.windowId.trim()
      : null) ??
    (typeof snapshot.tabId === 'string' && snapshot.tabId.trim().length > 0
      ? snapshot.tabId.trim()
      : typeof snapshot.tabId === 'number' && Number.isFinite(snapshot.tabId)
        ? String(Math.trunc(snapshot.tabId))
        : null);

  if (!streamId) {
    // Skip snapshots without valid streamId or windowId
    console.error(
      `[snapshotToLiveStreamEvent] Snapshot missing streamId and windowId - skipping:`,
      {
        sessionId,
        agentId,
        appId: snapshot.appId,
        appName: snapshot.appName,
        windowName: snapshot.windowName,
        status: snapshot.status,
        timestamp: snapshot.timestamp,
      }
    );
    debugLogToMain(
      'snapshotToLiveStreamEvent: missing streamId/windowId',
      {
        sessionId,
        agentId,
        appId: snapshot.appId,
        appName: snapshot.appName,
        windowName: snapshot.windowName,
        status: snapshot.status,
        timestamp: snapshot.timestamp,
      },
      'warn'
    );
    return null;
  }

  // Normalize status
  const rawStatus = typeof snapshot.status === 'string' ? snapshot.status : 'ended';
  let status: LiveStream['status'] =
    rawStatus === 'running' ? 'running' : rawStatus === 'error' ? 'error' : 'ended';
  if (options?.assumeFinalized && status === 'running') {
    status = 'ended';
  }

  // Normalize timestamp
  const now = Date.now();
  const timestamp =
    typeof snapshot.timestamp === 'number' && Number.isFinite(snapshot.timestamp)
      ? snapshot.timestamp
      : now;

  return {
    streamId,
    appId: snapshot.appId,
    appName: snapshot.appName,
    appIcon: snapshot.appIcon ?? null,
    windowId:
      (typeof snapshot.windowId === 'string' && snapshot.windowId.trim().length > 0
        ? snapshot.windowId
        : typeof snapshot.tabId === 'string' && snapshot.tabId.trim().length > 0
          ? snapshot.tabId
          : typeof snapshot.tabId === 'number' && Number.isFinite(snapshot.tabId)
            ? String(Math.trunc(snapshot.tabId))
            : streamId) ?? '',
    tabId:
      typeof snapshot.tabId === 'string'
        ? snapshot.tabId
        : typeof snapshot.tabId === 'number' && Number.isFinite(snapshot.tabId)
          ? String(Math.trunc(snapshot.tabId))
          : undefined,
    tabName: typeof snapshot.tabName === 'string' ? snapshot.tabName : undefined,
    windowName: snapshot.windowName ?? snapshot.tabName ?? '',
    timestamp,
    sessionId,
    agentId,
    createdAt: snapshot.createdAt ?? timestamp,
    updatedAt: snapshot.updatedAt ?? timestamp,
    status,
    frames: snapshot.frames ?? [],
    annotations: snapshot.annotations ?? [],
  };
};

/* eslint-disable no-control-regex */
const sanitizeOutputText = (value: string): string =>
  value
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '')
    .replace(/\u001b\[[0-9;]*[JKmsu]/g, '')
    .trimEnd();
/* eslint-enable no-control-regex */

const useSessionLiveStreams = (sessionId: string | null): SessionStreamMap | null => {
  const [liveStreamMap, setLiveStreamMap] = useState<SessionStreamMap | null>(() => {
    if (!sessionId) {
      return null;
    }
    return useLiveStreamStore.getState().streams[sessionId] ?? null;
  });

  useEffect(() => {
    if (!sessionId) {
      setLiveStreamMap(null);
      return;
    }

    setLiveStreamMap(useLiveStreamStore.getState().streams[sessionId] ?? null);

    const unsubscribe = useLiveStreamStore.subscribe(state => {
      setLiveStreamMap(state.streams[sessionId] ?? null);
    });

    return () => {
      unsubscribe();
    };
  }, [sessionId]);

  return liveStreamMap;
};

const parseEventTimestamp = (value: unknown): Date => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value);
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed);
    }
  }
  return new Date();
};

const extractToolOutputText = (result: unknown): string | null => {
  if (!result) return null;
  if (typeof result === 'string') return sanitizeOutputText(result);
  if (Array.isArray(result)) {
    const textSegments = result
      .map(entry => {
        if (!entry) return null;
        if (typeof entry === 'string') return entry;
        if (typeof entry === 'object' && typeof entry.text === 'string') {
          return entry.text;
        }
        return null;
      })
      .filter((entry): entry is string => Boolean(entry));
    return textSegments.length > 0 ? sanitizeOutputText(textSegments.join('\n')) : null;
  }
  if (typeof result === 'object') {
    const record = asRecord(result);
    const metaRecord = asRecord(record ? record['_meta'] : undefined);
    const metadataRecord = asRecord(record ? record['metadata'] : undefined);
    const terminalMetaRecord =
      asRecord(metaRecord ? metaRecord['terminal'] : undefined) ||
      asRecord(record ? record['terminal'] : undefined) ||
      asRecord(metadataRecord ? metadataRecord['terminal'] : undefined);

    if (terminalMetaRecord) {
      const rawOutput = terminalMetaRecord['rawOutput'];
      if (typeof rawOutput === 'string') {
        return sanitizeOutputText(rawOutput);
      }
      const output = terminalMetaRecord['output'];
      if (typeof output === 'string') {
        return sanitizeOutputText(output);
      }
    }

    const directOutput = record ? (record['output'] as unknown) : undefined;
    if (typeof directOutput === 'string') {
      return sanitizeOutputText(directOutput);
    }
    const stdout = record ? (record['stdout'] as unknown) : undefined;
    if (typeof stdout === 'string') {
      return sanitizeOutputText(stdout);
    }
  }
  return null;
};

type ControllerConfig = Omit<ChatDialogProps, 'messagePlaceholder' | 'allowSessionActions'> & {
  onProviderAuthRequired?: (payload: ProviderAuthRequiredPayload) => void;
  /** Local auto-approve override to suppress notifications during sync races. */
  autoApproveToolsOverride?: boolean;
};

export type AttachmentPayload = ChatAttachmentPayload;

const EXCALIDRAW_ATTACHMENT_MIME = 'application/vnd.excalidraw+json';

const normalizeNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const isSketchAttachment = (attachment: SessionMessageAttachment | AttachmentPayload): boolean => {
  const appId = normalizeNonEmptyString(attachment.appId)?.toLowerCase();
  if (appId === SKETCH_APP_ID) {
    return true;
  }
  const mimeType = normalizeNonEmptyString(attachment.mimeType)?.toLowerCase();
  return mimeType === EXCALIDRAW_ATTACHMENT_MIME;
};

type ChatDialogController = {
  message: string;
  setMessage: Dispatch<SetStateAction<string>>;
  loading: boolean;
  sessionId: string | null;
  setSessionId: Dispatch<SetStateAction<string | null>>;
  currentSession: SessionConversation | null;
  agent: ChatAgentSummary | null;
  agentConfig: Agent | ApiAgent | null;
  examplePhrases: string[];
  suggestedPhrases: SuggestedPhrasesResponse | null;
  streamingOutput: string;
  slowTextFillerText: string;
  isStreamingOutputSyntheticFiller: boolean;
  errorBanner: string | null;
  providerQuotaDialog: ProviderQuotaDialogState | null;
  providerQuotaDialogOpen: boolean;
  dismissProviderQuotaDialog: () => void;
  openProviderQuotaDialog: () => void;
  pendingToolApproval: SessionPausedAction | null;
  setPendingToolApproval: Dispatch<SetStateAction<SessionPausedAction | null>>;
  approvingToolId: string | null;
  rejectingToolId: string | null;
  liveStreams: LiveStream[];
  hasMessages: boolean;
  canSend: boolean;
  sessionMessages: SessionConversation['messages'];
  approvalToolName: string;
  handleApproveTool: (
    toolExecutionId: string,
    options?: {
      silent?: boolean;
      pendingApproval?: SessionPausedAction;
      manualActionId?: string;
    }
  ) => Promise<void>;
  handleRejectTool: (
    toolExecutionId: string,
    reason?: string,
    pendingApprovalOverride?: SessionPausedAction,
    manualActionIdOverride?: string
  ) => Promise<boolean>;
  handleSendMessage: (options?: { attachments?: AttachmentPayload[] | null }) => Promise<void>;
  sendTextMessage: (
    text: string,
    options?: { attachments?: AttachmentPayload[] | null }
  ) => Promise<void>;
  sendVoiceMessage: (
    text: string,
    options?: { attachments?: AttachmentPayload[] | null }
  ) => Promise<void>;
  restartWithMessage: (text: string) => Promise<void>;
  handleExamplePhraseClick: (phrase: string) => void;
  resetAndClose: () => void;
  clearErrorBanner: () => void;
  abortStreaming: () => Promise<void>;
  isChatActive: boolean;
  streamPreferences: StreamPreferences;
  reconnectSession: () => Promise<void>;
  handleQueueMessage: () => Promise<void>;
  handleQueuePendingMessage: () => Promise<void>;
  refreshQueuedMessages: (targetSessionId?: string) => Promise<void>;
  appendQueuedMessageLocally: (text: string, sessionId: string | null) => void;
  queuedMessages: SessionTodoItem[];
  queuedPendingCount: number;
  queueing: boolean;
  wasManuallyStoppedSession: boolean;
  hydratingSession: boolean;
  hasOlderHistory: boolean;
  loadingOlderHistory: boolean;
  loadOlderHistory: () => Promise<void>;
  stopLatchActive: boolean;
  awaitingUserMessage: boolean;
  /** Ensure a chat session exists for voice mode; returns the sessionId */
  ensureSessionForVoice: () => Promise<string | null>;
  /** Adopt a session ID created by the voice pipeline so chat mode hydrates the same session */
  syncSessionId: (sessionId: string) => void;
  /** Update local session context without waiting for hydration */
  updateLocalSessionContext: (
    sessionId: string,
    patch: Partial<SessionConversation['sessionContext']>
  ) => void;
  /** Mark an approval as resolved and clear paused approval state for the target session. */
  acknowledgeApprovalResolution: (
    toolExecutionId?: string | null,
    options?: { sessionId?: string | null }
  ) => void;
  /** Force refresh live stream snapshots for a session */
  forceHydrateLiveStreams: (sessionId?: string | null, agentId?: string | null) => void;
};

export function useChatDialogController({
  isOpen,
  onClose,
  agentId,
  initialMessage = '',
  initialAttachments = null,
  autoLaunch = false,
  onAutoLaunchComplete,
  initialSession = null,
  streamPreferencesOverride,
  agentConfigOverride = null,
  hideToolEvents = false,
  sessionApiConfig,
  forkSessionId = null,
  sessionContext = null,
  examplePhraseTagFilter = null,
  windowed = false,
  onProviderAuthRequired,
  autoApproveToolsOverride,
}: ControllerConfig): ChatDialogController {
  // For autoLaunch, don't prefill the input (user doesn't need to see it)
  // For manual launches, prefill by default
  const [message, setMessage] = useState(() => (autoLaunch ? '' : (initialMessage ?? '')));
  const [loading, setLoading] = useState(false);
  const biometricToolApprovalEnabled = useProviderSettingsStore(
    state => state.biometricToolApprovalEnabled
  );
  const proactiveAgentModeEnabled = useProviderSettingsStore(
    state => state.proactiveAgentModeEnabled
  );
  const normalizeSessionId = useCallback((value?: string | null): string | null => {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    const normalized = trimmed.toLowerCase();
    if (!trimmed || normalized === 'hidden' || normalized === 'wake-word-summon-listener') {
      return null;
    }
    return trimmed;
  }, []);

  const [sessionId, setSessionId] = useState<string | null>(() => {
    return normalizeSessionId(initialSession?.id) ?? normalizeSessionId(forkSessionId) ?? null;
  });
  const sessionIdRef = useRef<string | null>(sessionId);
  const [currentSession, setCurrentSession] = useState<SessionConversation | null>(null);
  const [providerQuotaDialog, setProviderQuotaDialog] = useState<ProviderQuotaDialogState | null>(
    null
  );
  const [providerQuotaDialogOpen, setProviderQuotaDialogOpen] = useState(false);
  const lastQuotaDialogSignatureRef = useRef<Record<string, string>>({});
  const lastProviderErrorSignatureRef = useRef<Record<string, string>>({});
  const dismissProviderQuotaDialog = useCallback(() => {
    setProviderQuotaDialogOpen(false);
  }, []);

  const openProviderQuotaDialog = useCallback(() => {
    if (providerQuotaDialog) {
      setProviderQuotaDialogOpen(true);
    }
  }, [providerQuotaDialog]);

  const normalizedSessionContext = useMemo(() => {
    if (typeof sessionContext !== 'string') {
      return null;
    }
    const trimmed = sessionContext.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, [sessionContext]);

  // When an initialSession arrives after mount (e.g., remote chat), seed session tracking
  // so hydration and rebuilds use the correct ID before any user-initiated streams start.
  useEffect(() => {
    const targetInitialId = normalizeSessionId(initialSession?.id);
    if (!targetInitialId) {
      return;
    }
    if (!sessionIdRef.current) {
      sessionIdRef.current = targetInitialId;
    }
    if (!sessionId) {
      setSessionId(targetInitialId);
    }
  }, [initialSession?.id, normalizeSessionId, sessionId]);

  useEffect(() => {
    const normalizedSessionId = normalizeSessionId(sessionId);
    if (!normalizedSessionId) {
      return;
    }
    if (endedSessionIdRef.current && endedSessionIdRef.current !== normalizedSessionId) {
      sessionEndedRef.current = false;
      endedSessionIdRef.current = null;
    }
  }, [normalizeSessionId, sessionId]);

  useEffect(() => {
    const normalizedSessionId = normalizeSessionId(sessionId);
    if (!normalizedSessionId || !currentSession?.id) {
      return;
    }
    if (normalizeSessionId(currentSession.id) === normalizedSessionId) {
      return;
    }
    // Clear stale session data when the session ID changes to avoid old messages flashing.
    setCurrentSession(null);
    setStreamingOutput('');
    syntheticFillerTextRef.current = null;
    streamingBufferRef.current = '';
  }, [currentSession?.id, normalizeSessionId, sessionId]);

  // Track locked streams to prevent status regression
  const liveStreamHydrationStateRef = useRef<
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
  const [hydratingSession, setHydratingSession] = useState(false);
  const [stopLatchActive, setStopLatchActive] = useState(false);
  const stopLatchTimerRef = useRef<number | null>(null);
  const stopLatchExpiresAtRef = useRef<number | null>(null);

  const clearStopLatch = useCallback(() => {
    setStopLatchActive(false);
    stopLatchExpiresAtRef.current = null;
    if (stopLatchTimerRef.current) {
      clearTimeout(stopLatchTimerRef.current);
      stopLatchTimerRef.current = null;
    }
  }, []);

  const activateStopLatch = useCallback((durationMs = 12000) => {
    stopLatchExpiresAtRef.current = Date.now() + durationMs;
    setStopLatchActive(true);
    if (stopLatchTimerRef.current) {
      clearTimeout(stopLatchTimerRef.current);
    }
    stopLatchTimerRef.current = window.setTimeout(() => {
      setStopLatchActive(false);
      stopLatchExpiresAtRef.current = null;
      stopLatchTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => () => clearStopLatch(), [clearStopLatch]);
  const pruneToolStreams = useCallback((_targetSessionId: string) => {
    // No-op: All streams should persist after session ends
  }, []);

  const updateToolExecutionRecord = useCallback(
    (
      targetSessionId: string,
      executionId: string,
      updater: (previous?: ToolExecutionRecord) => ToolExecutionRecord | null
    ) => {
      if (!executionId) {
        return;
      }

      // Update local state
      setCurrentSession(prev => {
        if (!prev || prev.id !== targetSessionId) {
          return prev;
        }

        const existingExecutions = prev.toolExecutions ?? [];
        const index = existingExecutions.findIndex(exec => exec.id === executionId);
        const previousRecord = index >= 0 ? existingExecutions[index] : undefined;
        const nextRecord = updater(previousRecord);

        if (!nextRecord) {
          if (index === -1) {
            return prev;
          }
          const reducedExecutions = [...existingExecutions];
          reducedExecutions.splice(index, 1);
          return {
            ...prev,
            toolExecutions: reducedExecutions,
          };
        }

        const nextExecutions = [...existingExecutions];
        if (index >= 0) {
          nextExecutions[index] = nextRecord;
        } else {
          nextExecutions.push(nextRecord);
        }

        return {
          ...prev,
          toolExecutions: nextExecutions,
        };
      });

      // Also sync to cross-window store for overlay windows
      // This ensures executing tools are visible in all windows
      const storeState = useSessionConversationStore.getState();
      const storeConvo = storeState.conversations[targetSessionId];
      if (storeConvo) {
        const existingExecutions = storeConvo.toolExecutions ?? [];
        const index = existingExecutions.findIndex(exec => exec.id === executionId);
        const previousRecord = index >= 0 ? existingExecutions[index] : undefined;
        const nextRecord = updater(previousRecord);

        if (nextRecord) {
          const nextExecutions = [...existingExecutions];
          if (index >= 0) {
            nextExecutions[index] = nextRecord;
          } else {
            nextExecutions.push(nextRecord);
          }
          storeState.updateConversation(targetSessionId, {
            ...storeConvo,
            toolExecutions: nextExecutions,
          });
        } else if (index >= 0) {
          const reducedExecutions = [...existingExecutions];
          reducedExecutions.splice(index, 1);
          storeState.updateConversation(targetSessionId, {
            ...storeConvo,
            toolExecutions: reducedExecutions,
          });
        }
      }
    },
    []
  );
  const [forkedFromSessionId, setForkedFromSessionId] = useState<string | null>(forkSessionId);
  const [streamingOutput, setStreamingOutput] = useState('');
  const [slowTextFillerText, setSlowTextFillerText] = useState('');
  // Buffer for throttled streaming output updates (reduces UI flashing)
  const streamingBufferRef = useRef('');
  const streamingOutputRef = useRef('');
  const streamingThrottleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syntheticFillerTextRef = useRef<string | null>(null);
  const [slowTextFillerPending, setSlowTextFillerPending] = useState(false);
  const isSyntheticFillerOutput = useCallback((value: string | null | undefined): boolean => {
    if (typeof value !== 'string') {
      return false;
    }
    const marker = syntheticFillerTextRef.current;
    if (!marker) {
      return false;
    }
    return areEquivalentTextChatFillerPhrases(value, marker);
  }, []);

  // Filler phrase timers for slow text responses.
  const fillerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fillerIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const fillerRotationIndexRef = useRef(0);
  const FILLER_INITIAL_DELAY_MS = 3000;
  const FILLER_ROTATION_INTERVAL_MS = 5000;

  const clearSlowTextFillers = useCallback(
    (options: { clearText?: boolean } = {}) => {
      const { clearText = true } = options;
      if (fillerTimerRef.current) {
        clearTimeout(fillerTimerRef.current);
        fillerTimerRef.current = null;
      }
      if (fillerIntervalRef.current) {
        clearInterval(fillerIntervalRef.current);
        fillerIntervalRef.current = null;
      }
      if (clearText) {
        setSlowTextFillerPending(false);
        setSlowTextFillerText('');
        syntheticFillerTextRef.current = null;
        fillerRotationIndexRef.current = 0;
      }
    },
    [setSlowTextFillerPending, setSlowTextFillerText]
  );
  const [streamHealthTick, setStreamHealthTick] = useState(0);
  const [activeSessionsConnectionState, setActiveSessionsConnectionState] =
    useState<SSEConnectionState>(() => sseSubscriptionManager.getConnectionState());
  const isConnectionDegraded =
    activeSessionsConnectionState === 'reconnecting' ||
    activeSessionsConnectionState === 'disconnected';

  useEffect(() => {
    streamingOutputRef.current = streamingOutput;
  }, [streamingOutput]);

  useEffect(
    () => sseSubscriptionManager.subscribeToConnectionState(setActiveSessionsConnectionState),
    []
  );

  const [pendingToolApproval, setPendingToolApproval] = useState<SessionPausedAction | null>(null);
  const resolvedApprovalIdsRef = useRef<string[]>([]);
  const resolvedApprovalIdSetRef = useRef<Set<string>>(new Set());
  const rememberResolvedApproval = useCallback((id: string) => {
    if (!id) {
      return;
    }
    if (resolvedApprovalIdSetRef.current.has(id)) {
      return;
    }
    resolvedApprovalIdSetRef.current.add(id);
    resolvedApprovalIdsRef.current.push(id);
    if (resolvedApprovalIdsRef.current.length > 50) {
      const removed = resolvedApprovalIdsRef.current.shift();
      if (removed) {
        resolvedApprovalIdSetRef.current.delete(removed);
      }
    }
  }, []);
  const wasResolvedApproval = useCallback(
    (id: string) => resolvedApprovalIdSetRef.current.has(id),
    []
  );
  // Track local abort state to immediately suppress active UI when stop is pressed
  // This avoids the flash where store hasn't updated yet but local state has
  const [locallyAborted, setLocallyAborted] = useState(false);
  const [awaitingUserMessage, setAwaitingUserMessage] = useState(false);
  useEffect(() => {
    if (!pendingToolApproval) {
      return;
    }
    // Don't auto-focus if agent mode (autoApproveTools) is enabled - the tool will auto-approve
    // and we don't want to steal focus from whatever the user is working on
    const isAgentModeEnabled =
      currentSession?.sessionContext?.autoApproveTools === true ||
      autoApproveToolsOverride === true;
    const isManual =
      pendingToolApproval?.type === 'manual' || pendingToolApproval?.type === 'permission';
    if (isAgentModeEnabled && !isManual) {
      return;
    }
    if (window.electronAPI?.focusApp) {
      window.electronAPI
        .focusApp()
        .catch((error: unknown) =>
          console.warn('[ChatDialogController] Failed to focus app for tool approval:', error)
        );
    }
  }, [
    pendingToolApproval?.id,
    pendingToolApproval?.type,
    currentSession?.sessionContext?.autoApproveTools,
    autoApproveToolsOverride,
  ]);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [approvingToolId, setApprovingToolId] = useState<string | null>(null);
  const [rejectingToolId, setRejectingToolId] = useState<string | null>(null);
  const [queuedMessages, setQueuedMessages] = useState<SessionTodoItem[]>([]);
  const [queuedPendingCount, setQueuedPendingCount] = useState<number>(0);
  const [queueSubmitting, setQueueSubmitting] = useState(false);
  // Suggested phrases fetched from storage (stored by finalize when memoryEnabled)
  const [suggestedPhrases, setSuggestedPhrases] = useState<SuggestedPhrasesResponse | null>(null);
  // Session-scoped proactive phrases generated from live apps/windows/tabs context.
  const [proactiveExamplePhrases, setProactiveExamplePhrases] = useState<
    Array<{ phrase: string; tags?: string[] }>
  >([]);
  const [proactivePhraseOrderMode, setProactivePhraseOrderMode] = useState<'prioritize' | 'append'>(
    'append'
  );
  const proactivePhraseSessionsRequestedRef = useRef<Set<string>>(new Set());
  const proactivePhraseCacheRef =
    useRef<Map<string, CachedProactivePhraseEntry>>(proactivePhraseAppCache);
  const proactivePhraseSessionRef = useRef<string | null>(null);
  const sessionEndedRef = useRef(false);
  const endedSessionIdRef = useRef<string | null>(null);

  const initialMessageRef = useRef(initialMessage || '');
  const autoLaunchTriggeredRef = useRef(false);
  const previousIsOpenRef = useRef(false);
  const sessionResetOpenRef = useRef(false);
  const hydratedSessionsRef = useRef<Set<string>>(new Set());
  const [historyPaginationBySession, setHistoryPaginationBySession] = useState<
    Record<string, SessionHistoryPaginationState>
  >({});
  const activeStreamIdRef = useRef<string | null>(null);
  const activeStreamControllerRef = useRef<AbortController | null>(null);
  const sessionStreamRecoveryAttemptAtRef = useRef<Record<string, number>>({});
  // Sessions in retry backoff stay active until retry attempts are exhausted.
  const retryBackoffSessionsRef = useRef<Set<string>>(new Set());
  const approvalTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastToolApprovalAuthAtRef = useRef<number | null>(null);
  // Guard against double-click race condition - blocks duplicate submissions synchronously
  const isSendingRef = useRef(false);
  const forkHydratedRef = useRef(false);
  const { showToolApprovalNotification } = useToolApprovalNotifications({ agentId });
  // Ref to store handleApproveTool for use in processStreamEvent without adding it to dependencies
  const handleApproveToolRef = useRef<
    | ((
        toolExecutionId: string,
        options?: {
          silent?: boolean;
          skipBiometric?: boolean;
          pendingApproval?: SessionPausedAction;
          manualActionId?: string;
        }
      ) => Promise<void>)
    | undefined
  >(undefined);
  useEffect(() => {
    if (!pendingToolApproval) {
      return;
    }
    if (pendingToolApproval.type === 'manual' || pendingToolApproval.type === 'permission') {
      return;
    }
    const isAgentModeEnabled =
      currentSession?.sessionContext?.autoApproveTools === true ||
      autoApproveToolsOverride === true;
    if (!isAgentModeEnabled) {
      return;
    }
    if (approvingToolId === pendingToolApproval.id) {
      return;
    }
    if (handleApproveToolRef.current) {
      void handleApproveToolRef.current(pendingToolApproval.id, {
        silent: true,
        skipBiometric: !biometricToolApprovalEnabled,
        pendingApproval: pendingToolApproval,
      });
    }
  }, [
    pendingToolApproval?.id,
    pendingToolApproval?.type,
    currentSession?.sessionContext?.autoApproveTools,
    autoApproveToolsOverride,
    approvingToolId,
    biometricToolApprovalEnabled,
  ]);

  const updateAwaitingUserMessageState = useCallback((targetSessionId: string | null) => {
    if (!targetSessionId) {
      setAwaitingUserMessage(false);
      return;
    }
    const next = Boolean(
      awaitingUserMessageRef.current[targetSessionId] ||
      hiddenUntilUserMessageRef.current[targetSessionId]
    );
    setAwaitingUserMessage(prev => (prev === next ? prev : next));
  }, []);

  const updateLocalSessionContext = useCallback(
    (targetSessionId: string, patch: Partial<SessionConversation['sessionContext']>) => {
      if (!targetSessionId) {
        return;
      }
      if (typeof patch.awaitingUserMessage === 'boolean') {
        awaitingUserMessageRef.current[targetSessionId] = patch.awaitingUserMessage;
      }
      if (typeof patch.hiddenUntilUserMessage === 'boolean') {
        hiddenUntilUserMessageRef.current[targetSessionId] = patch.hiddenUntilUserMessage;
      }
      updateAwaitingUserMessageState(targetSessionId);
      const store = useSessionConversationStore.getState();
      const existing = store.getConversation(targetSessionId);
      if (existing) {
        const existingContext = existing.sessionContext ?? {};
        const hasChanges = Object.entries(patch).some(
          ([key, value]) => (existingContext as Record<string, unknown>)[key] !== value
        );
        if (!hasChanges) {
          return;
        }
        const nextSessionContext = mergeSessionContext(existing.sessionContext, patch) ?? {
          ...(existing.sessionContext ?? {}),
          ...patch,
        };
        const updated = { ...existing, sessionContext: nextSessionContext };
        store.updateConversation(targetSessionId, updated);
        const contextSnapshot = sessionContextRef.current[targetSessionId];
        if (contextSnapshot) {
          sessionContextRef.current[targetSessionId] = {
            ...contextSnapshot,
            sessionContext: nextSessionContext,
          };
        }
        if (currentSession?.id === targetSessionId) {
          setCurrentSession(prev =>
            prev ? { ...prev, sessionContext: nextSessionContext } : prev
          );
        }
        return;
      }

      if (currentSession?.id === targetSessionId) {
        const currentContext = currentSession.sessionContext ?? {};
        const hasChanges = Object.entries(patch).some(
          ([key, value]) => (currentContext as Record<string, unknown>)[key] !== value
        );
        if (!hasChanges) {
          return;
        }
        const nextSessionContext = mergeSessionContext(currentSession.sessionContext, patch) ?? {
          ...(currentSession.sessionContext ?? {}),
          ...patch,
        };
        setCurrentSession(prev => (prev ? { ...prev, sessionContext: nextSessionContext } : prev));
        const contextSnapshot = sessionContextRef.current[targetSessionId];
        if (contextSnapshot) {
          sessionContextRef.current[targetSessionId] = {
            ...contextSnapshot,
            sessionContext: nextSessionContext,
          };
        }
      }
    },
    [currentSession, updateAwaitingUserMessageState]
  );

  const updateLastDialogContent = useCallback(
    (
      targetSessionId: string,
      content: string | null | undefined,
      kind: SessionConversation['sessionContext']['lastDialogKind'],
      updatedAt?: number
    ) => {
      const trimmed = typeof content === 'string' ? content.trim() : '';
      if (!trimmed || !targetSessionId) {
        return;
      }
      updateLocalSessionContext(targetSessionId, {
        lastDialogContent: trimmed,
        lastDialogKind: kind,
        lastDialogUpdatedAt: updatedAt ?? Date.now(),
      });
    },
    [updateLocalSessionContext]
  );

  useEffect(() => {
    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    updateAwaitingUserMessageState(activeSessionId);
  }, [currentSession?.id, sessionId, updateAwaitingUserMessageState]);

  useEffect(() => {
    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    const context = currentSession?.sessionContext;
    if (!activeSessionId || !context) {
      return;
    }
    let changed = false;
    if (typeof context.awaitingUserMessage === 'boolean') {
      if (awaitingUserMessageRef.current[activeSessionId] !== context.awaitingUserMessage) {
        awaitingUserMessageRef.current[activeSessionId] = context.awaitingUserMessage;
        changed = true;
      }
    }
    if (typeof context.hiddenUntilUserMessage === 'boolean') {
      if (hiddenUntilUserMessageRef.current[activeSessionId] !== context.hiddenUntilUserMessage) {
        hiddenUntilUserMessageRef.current[activeSessionId] = context.hiddenUntilUserMessage;
        changed = true;
      }
    }
    if (changed) {
      updateAwaitingUserMessageState(activeSessionId);
    }
    if (context.awaitingUserMessage || context.hiddenUntilUserMessage) {
      setLoading(false);
    }
  }, [
    currentSession?.id,
    currentSession?.sessionContext?.awaitingUserMessage,
    currentSession?.sessionContext?.hiddenUntilUserMessage,
    sessionId,
    updateAwaitingUserMessageState,
  ]);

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
        lastWarningAt: number;
      }
    >
  >({});
  const sessionContextRef = useRef<Record<string, SessionContextSnapshot>>({});
  const appliedSnapshotVersionRef = useRef<number | null>(null);
  const pendingClientMessagesRef = useRef<Record<string, SessionMessage[]>>({});
  const awaitingUserMessageRef = useRef<Record<string, boolean>>({});
  const hiddenUntilUserMessageRef = useRef<Record<string, boolean>>({});
  const queuedMessageStartRef = useRef<Record<string, number>>({});
  const followUpReceivedAtRef = useRef<Record<string, number>>({});
  const queueSubmittingRef = useRef<Record<string, boolean>>({});
  const lastQueuedMessageRef = useRef<Record<string, { message: string; timestamp: number }>>({});

  const { info, error: showError } = useToast();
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
        if (!isSketchAttachment(attachment)) {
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
  const effectiveSessionId =
    sessionIdRef.current ??
    sessionId ??
    initialSession?.id ??
    forkSessionId ??
    currentSession?.id ??
    null;
  const liveStreamMapRaw = useSessionLiveStreams(effectiveSessionId);
  const refreshQueuedMessages = useCallback(
    async (targetSessionId?: string, options?: { force?: boolean }) => {
      const activeSessionId =
        targetSessionId ?? sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      if (!activeSessionId) {
        setQueuedMessages([]);
        setQueuedPendingCount(0);
        return;
      }

      const computeRemainingCount = (items: SessionTodoItem[]): number =>
        (items ?? []).filter(item => isTodoPendingLikeStatus(item.status)).length;

      const normalizeTodos = (items: SessionTodoItem[] | any[]): SessionTodoItem[] => {
        const nowIso = new Date().toISOString();
        return (items ?? []).map(item => {
          const createdAt =
            typeof item?.createdAt === 'string' && item.createdAt.trim() ? item.createdAt : nowIso;
          const updatedAt =
            typeof item?.updatedAt === 'string' && item.updatedAt.trim()
              ? item.updatedAt
              : createdAt;
          return {
            id: item.id ?? crypto.randomUUID(),
            content: item.content ?? '',
            status: item.status ?? 'pending',
            proof: item.proof,
            cancelledReason: item.cancelledReason,
            cancelledType: item.cancelledType,
            reasonNotPossible: item.reasonNotPossible,
            type: item.type,
            createdAt,
            updatedAt,
            order: item.order,
            metadata: item.metadata,
          } as SessionTodoItem;
        });
      };

      const updateFromResult = (items: SessionTodoItem[], pendingCountOverride?: number) => {
        const pendingCount =
          typeof pendingCountOverride === 'number'
            ? pendingCountOverride
            : computeRemainingCount(items);
        setQueuedMessages(items);
        setQueuedPendingCount(pendingCount);
      };

      const refreshKey = `${agentId ?? 'unknown'}:${activeSessionId}`;
      const forceRefresh = options?.force === true;
      for (const [key, snapshot] of queuedTodoRefreshCache.entries()) {
        if (Date.now() - snapshot.fetchedAt > QUEUED_TODO_CACHE_MAX_AGE_MS) {
          queuedTodoRefreshCache.delete(key);
        }
      }
      const cachedSnapshot = queuedTodoRefreshCache.get(refreshKey);
      if (
        forceRefresh &&
        cachedSnapshot &&
        Date.now() - cachedSnapshot.fetchedAt < QUEUED_TODO_FORCE_REFRESH_COOLDOWN_MS
      ) {
        updateFromResult(cachedSnapshot.items, cachedSnapshot.pendingCount);
        return;
      }
      if (cachedSnapshot && Date.now() - cachedSnapshot.fetchedAt < QUEUED_TODO_REFRESH_CACHE_MS) {
        updateFromResult(cachedSnapshot.items, cachedSnapshot.pendingCount);
        return;
      }

      try {
        let inflight = queuedTodoRefreshInflight.get(refreshKey);
        if (!inflight) {
          inflight = (async (): Promise<QueuedTodoSnapshot | null> => {
            const result = await p1_todoTools.todo({ action: 'view' }, 'UI: Load session todos', {
              agentId,
              sessionId: activeSessionId,
              source: 'user',
              userInitiated: true,
            });
            if (!result.success || !result.data) {
              return null;
            }
            const rawTodos = (result.data as any).todos ?? (result.data as any).items ?? [];
            const todos = normalizeTodos(Array.isArray(rawTodos) ? rawTodos : []);
            const pendingCount = deriveQueuedTodoPendingCount({
              items: todos,
              pendingCount: (result.data as any).pending,
              summary: (result.data as any).summary,
            });
            const snapshot: QueuedTodoSnapshot = {
              items: todos,
              pendingCount:
                typeof pendingCount === 'number' ? pendingCount : computeRemainingCount(todos),
              fetchedAt: Date.now(),
            };
            queuedTodoRefreshCache.set(refreshKey, snapshot);
            return snapshot;
          })().finally(() => {
            queuedTodoRefreshInflight.delete(refreshKey);
          });
          queuedTodoRefreshInflight.set(refreshKey, inflight);
        }
        const snapshot = await inflight;
        if (snapshot) {
          updateFromResult(snapshot.items, snapshot.pendingCount);
        }
      } catch (error) {
        console.warn('⚠️ [ChatDialog] Failed to refresh todos:', error);
      }
    },
    [agentId]
  );

  const initialSessionId = initialSession?.id ?? null;
  const storeSessionKey = sessionId ?? initialSessionId ?? forkSessionId ?? null;
  const storeSessionIsActive = useSessionStreamingStore(
    useCallback(
      state => (storeSessionKey ? state.isActive(storeSessionKey) : false),
      [storeSessionKey]
    )
  );
  const storeActiveSession = storeSessionKey ? activeSessionsMap[storeSessionKey] : undefined;
  const storeSessionEnded = storeSessionKey ? Boolean(endedSessionsMap[storeSessionKey]) : false;
  const storeSessionStopped =
    Boolean(storeActiveSession && storeActiveSession.status === 'stopped') && !storeSessionEnded;
  const isStoppedSession = storeSessionEnded || storeSessionStopped;
  const wasManuallyStoppedSession = storeSessionStopped;
  // Mark active when the session is alive (not ended/stopped), even if it's between tool steps.
  const storeSessionActiveStatus =
    Boolean(storeActiveSession && storeActiveSession.status === 'active') && !storeSessionEnded;
  const storeSessionAlive =
    (storeSessionActiveStatus || storeSessionIsActive) && !locallyAborted && !awaitingUserMessage;
  const activeStatusMismatchLoggedRef = useRef(false);

  useEffect(() => {
    const hasMismatch =
      Boolean(storeSessionKey) && storeSessionActiveStatus && !storeSessionIsActive;
    if (!hasMismatch) {
      activeStatusMismatchLoggedRef.current = false;
      return;
    }
    if (activeStatusMismatchLoggedRef.current) {
      return;
    }
    activeStatusMismatchLoggedRef.current = true;
    // Useful for diagnosing stop/send flicker between tool events:
    // session is alive by status, but transient streaming flags dropped.
    console.log(
      '[ChatDialogController] Session active-status/streaming mismatch:',
      JSON.stringify({
        sessionId: storeSessionKey ?? null,
        storeSessionActiveStatus,
        storeSessionIsActive,
        storeSessionEnded,
        storeSessionStopped,
        activeStatus: storeActiveSession?.status ?? null,
        isStreaming: storeActiveSession?.isStreaming ?? null,
        hasPendingApproval: storeActiveSession?.hasPendingApproval ?? null,
        lastActivity: storeActiveSession?.lastActivity ?? null,
        streamingUpdatedAt: storeActiveSession?.streamingUpdatedAt ?? null,
      })
    );
  }, [
    storeActiveSession?.hasPendingApproval,
    storeActiveSession?.isStreaming,
    storeActiveSession?.lastActivity,
    storeActiveSession?.status,
    storeActiveSession?.streamingUpdatedAt,
    storeSessionActiveStatus,
    storeSessionEnded,
    storeSessionIsActive,
    storeSessionKey,
    storeSessionStopped,
  ]);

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
      void sessionEventsManager.forceReconnect(storeSessionKey, targetAgentId).catch(error => {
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
  const effectiveLoadingRef = useRef(effectiveLoading);
  const loadingDebugTimerRef = useRef<number | null>(null);
  const loadingDebugLoggedRef = useRef(false);
  const previousLoadingRef = useRef<boolean | null>(null);
  const previousLoadingLogRef = useRef<boolean | null>(null);

  useEffect(() => {
    effectiveLoadingRef.current = effectiveLoading;
  }, [effectiveLoading]);

  useEffect(() => {
    if (!ENABLE_SESSION_DEBUG_LOGS) {
      return;
    }
    if (!effectiveLoading) {
      loadingDebugLoggedRef.current = false;
      if (loadingDebugTimerRef.current) {
        clearTimeout(loadingDebugTimerRef.current);
        loadingDebugTimerRef.current = null;
      }
      return;
    }

    if (loadingDebugTimerRef.current || loadingDebugLoggedRef.current) {
      return;
    }

    loadingDebugTimerRef.current = window.setTimeout(() => {
      loadingDebugTimerRef.current = null;
      if (!effectiveLoadingRef.current || loadingDebugLoggedRef.current) {
        return;
      }
      loadingDebugLoggedRef.current = true;

      const awaitingUserMessage =
        storeSessionKey && awaitingUserMessageRef.current[storeSessionKey] === true;
      const hiddenUntilUserMessage =
        storeSessionKey && hiddenUntilUserMessageRef.current[storeSessionKey] === true;

      console.error(
        '[ChatDialogController] Loading stuck snapshot:',
        JSON.stringify({
          sessionId: sessionId ?? currentSession?.id ?? storeSessionKey ?? null,
          loading,
          isStoreStreaming,
          stopLatchActive,
          stopLatchExpiresAt: stopLatchExpiresAtRef.current,
          locallyAborted,
          awaitingUserMessage,
          hiddenUntilUserMessage,
          pendingToolApprovalId: pendingToolApproval?.id ?? null,
          pendingToolApprovalStatus: pendingToolApproval?.status ?? null,
          storeSessionEnded,
          storeSessionStopped,
          hasExecutingToolExecution,
          storeActiveSession: storeActiveSession
            ? {
                status: storeActiveSession.status,
                isStreaming: storeActiveSession.isStreaming,
                hasPendingApproval: storeActiveSession.hasPendingApproval,
                streamingUpdatedAt: storeActiveSession.streamingUpdatedAt,
                lastActivity: storeActiveSession.lastActivity,
              }
            : null,
          liveStreamsRunning,
          streamingOutputLength: streamingOutput?.length ?? 0,
          streamingBufferLength: streamingBufferRef.current.length,
        })
      );
    }, 1500);

    return () => {
      if (loadingDebugTimerRef.current) {
        clearTimeout(loadingDebugTimerRef.current);
        loadingDebugTimerRef.current = null;
      }
    };
  }, [
    currentSession?.id,
    effectiveLoading,
    hasExecutingToolExecution,
    isStoreStreaming,
    liveStreamsRunning,
    loading,
    locallyAborted,
    pendingToolApproval?.id,
    pendingToolApproval?.status,
    sessionId,
    storeActiveSession,
    storeSessionEnded,
    storeSessionKey,
    storeSessionStopped,
    stopLatchActive,
    streamingOutput,
  ]);

  useEffect(() => {
    if (!ENABLE_SESSION_DEBUG_LOGS) {
      return;
    }
    if (previousLoadingRef.current === effectiveLoading) {
      return;
    }
    previousLoadingRef.current = effectiveLoading;
    sessionDebugLog(() => [
      '🔎 [ChatDialogController] effectiveLoading changed:',
      {
        sessionId: storeSessionKey,
        effectiveLoading,
        loading,
        isStoreStreaming,
        hasExecutingToolExecution,
        stopLatchActive,
        sessionEnded: sessionEndedRef.current,
        storeActiveSession: storeActiveSession
          ? {
              status: storeActiveSession.status,
              isStreaming: storeActiveSession.isStreaming,
              hasPendingApproval: storeActiveSession.hasPendingApproval,
              lastActivity: storeActiveSession.lastActivity,
              streamingUpdatedAt: storeActiveSession.streamingUpdatedAt,
            }
          : null,
      },
    ]);
  }, [
    effectiveLoading,
    hasExecutingToolExecution,
    loading,
    isStoreStreaming,
    stopLatchActive,
    storeSessionKey,
    storeActiveSession?.status,
    storeActiveSession?.isStreaming,
    storeActiveSession?.hasPendingApproval,
    storeActiveSession?.lastActivity,
    storeActiveSession?.streamingUpdatedAt,
  ]);

  useEffect(() => {
    if (previousLoadingLogRef.current === effectiveLoading) {
      return;
    }
    previousLoadingLogRef.current = effectiveLoading;
    if (!effectiveLoading) {
      console.log(
        '[ChatDialogController] effectiveLoading cleared:',
        JSON.stringify({
          sessionId: sessionId ?? currentSession?.id ?? storeSessionKey ?? null,
          loading,
          isStoreStreaming,
          hasExecutingToolExecution,
          stopLatchActive,
        })
      );
      return;
    }
    console.log(
      '[ChatDialogController] effectiveLoading set:',
      JSON.stringify({
        sessionId: sessionId ?? currentSession?.id ?? storeSessionKey ?? null,
        loading,
        isStoreStreaming,
        hasExecutingToolExecution,
        stopLatchActive,
        awaitingUserMessage: storeSessionKey
          ? awaitingUserMessageRef.current[storeSessionKey]
          : null,
        hiddenUntilUserMessage: storeSessionKey
          ? hiddenUntilUserMessageRef.current[storeSessionKey]
          : null,
        pendingToolApprovalId: pendingToolApproval?.id ?? null,
        pendingToolApprovalStatus: pendingToolApproval?.status ?? null,
        storeSessionEnded,
        storeSessionStopped,
        storeActiveSession: storeActiveSession
          ? {
              status: storeActiveSession.status,
              isStreaming: storeActiveSession.isStreaming,
              hasPendingApproval: storeActiveSession.hasPendingApproval,
              lastActivity: storeActiveSession.lastActivity,
              streamingUpdatedAt: storeActiveSession.streamingUpdatedAt,
            }
          : null,
        liveStreamsRunning,
        streamingOutputLength: streamingOutput?.length ?? 0,
      })
    );
  }, [
    effectiveLoading,
    hasExecutingToolExecution,
    loading,
    isStoreStreaming,
    stopLatchActive,
    storeSessionKey,
    pendingToolApproval?.id,
    pendingToolApproval?.status,
    storeSessionEnded,
    storeSessionStopped,
    storeActiveSession,
    liveStreamsRunning,
    streamingOutput?.length,
    currentSession?.id,
    sessionId,
  ]);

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

  useEffect(() => {
    const session = currentSession;
    if (!session?.id) {
      return;
    }
    const messages = session.messages ?? [];
    if (messages.length === 0) {
      return;
    }
    let latestAssistant: SessionMessage | null = null;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const entry = messages[index];
      if (entry.role !== 'assistant') {
        continue;
      }
      if (typeof entry.content !== 'string') {
        continue;
      }
      const trimmed = entry.content.trim();
      if (!trimmed) {
        continue;
      }
      latestAssistant = {
        ...entry,
        content: trimmed,
      };
      break;
    }
    if (!latestAssistant) {
      return;
    }
    const metadata = latestAssistant.metadata as Record<string, unknown> | undefined;
    const providerEventType =
      typeof metadata?.providerEventType === 'string' ? metadata.providerEventType : null;
    const messageText = latestAssistant.content as string;
    const isQuotaEvent = providerEventType === 'provider_quota_exceeded';
    const isAuthEvent = providerEventType === 'provider_error' && isAuthErrorMessage(messageText);
    if (!isQuotaEvent && !isAuthEvent) {
      return;
    }
    const timestampValue = ensureDate(latestAssistant.timestamp ?? Date.now()).getTime();
    const signature = `${latestAssistant.role}:${messageText}:${timestampValue}`;
    const lastSignature = lastQuotaDialogSignatureRef.current[session.id];
    if (lastSignature === signature) {
      return;
    }
    lastQuotaDialogSignatureRef.current[session.id] = signature;

    const providerFromMetadata =
      typeof metadata?.provider === 'string' ? metadata.provider.trim() : null;
    const normalizedProvider =
      normalizeProviderInput(providerFromMetadata) ??
      normalizeProviderInput(session.sessionContext?.providerSettings?.chatProvider) ??
      normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ??
      null;
    const providerDisplay =
      normalizedProvider !== null ? providerDisplayLabel(normalizedProvider) : null;
    const providerLabel =
      providerDisplay ??
      (providerFromMetadata && providerFromMetadata.length > 0 ? providerFromMetadata : 'Provider');

    setProviderQuotaDialog({
      provider: normalizedProvider,
      providerLabel,
      message: messageText,
      sessionId: session.id,
      kind: isAuthEvent ? 'account' : 'quota',
    });
    setProviderQuotaDialogOpen(true);
  }, [currentSession, resolvedAgent?.providerSettings?.chatProvider]);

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

  const applySnapshotsToLiveStreamStore = useCallback(
    (
      targetSessionId: string | null | undefined,
      targetAgentId: string | null | undefined,
      snapshots?: Record<string, LiveStream> | null,
      options: { force?: boolean; assumeFinalized?: boolean } = {}
    ) => {
      if (!targetSessionId || !targetAgentId || !snapshots || Object.keys(snapshots).length === 0) {
        return;
      }

      // Prevent race condition: don't overwrite populated frames with empty snapshots
      // This can happen when session context snapshots (with empty frames) arrive
      // after state.json has already populated the store with valid frames
      const existingStreams = useLiveStreamStore.getState().streams[targetSessionId];
      const existingHasFrames =
        existingStreams && Object.values(existingStreams).some(s => (s.frames?.length ?? 0) > 0);

      if (existingHasFrames && !options.force) {
        const incomingHasFrames = Object.values(snapshots).some(
          s => ((s as any).frames?.length ?? 0) > 0
        );
        if (!incomingHasFrames) {
          // Don't overwrite populated frames with empty snapshots
          return;
        }
      }

      const snapshotEntries = Object.values(snapshots)
        .map(snapshot =>
          snapshotToLiveStreamEvent(snapshot, targetSessionId, targetAgentId, {
            assumeFinalized: options.assumeFinalized,
          })
        )
        .filter((entry): entry is LiveStream => Boolean(entry));

      if (snapshotEntries.length === 0) {
        if (!options.force) {
          return;
        }
        return;
      }

      const liveStreamStoreState = useLiveStreamStore.getState();
      const sessionStreams = liveStreamStoreState.streams[targetSessionId] ?? {};
      const entriesToHydrate: LiveStream[] = [];

      snapshotEntries.forEach(entry => {
        let mergedEntry = entry;
        const storeEntry = sessionStreams[entry.streamId];

        // For terminal streams, preserve the longer text content
        if (entry.appId === 'terminal' && storeEntry) {
          const existingText = getLatestTerminalText(storeEntry) ?? '';
          const incomingText = getLatestTerminalText(entry) ?? '';

          // If existing has more content, preserve existing frames
          if (existingText.length > 0 && existingText.length > incomingText.length) {
            mergedEntry = {
              ...entry,
              frames: storeEntry.frames,
            };
          }
        }

        // For visual streams, preserve existing frames if incoming has none
        if (
          storeEntry &&
          (!entry.frames || entry.frames.length === 0) &&
          (storeEntry.frames?.length ?? 0) > 0
        ) {
          mergedEntry = {
            ...mergedEntry,
            frames: storeEntry.frames,
            updatedAt: storeEntry.updatedAt ?? mergedEntry.updatedAt,
          };
        }

        if (
          (!mergedEntry.appIcon ||
            (typeof mergedEntry.appIcon === 'string' && mergedEntry.appIcon.trim().length === 0)) &&
          storeEntry?.appIcon
        ) {
          mergedEntry = {
            ...mergedEntry,
            appIcon: storeEntry.appIcon,
          };
        }

        entriesToHydrate.push(mergedEntry);
      });

      if (entriesToHydrate.length > 0) {
        useLiveStreamStore
          .getState()
          .hydrateStreams(targetSessionId, entriesToHydrate, targetAgentId ?? undefined);
      }
    },
    []
  );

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

  // Track when we last submitted to prevent refresh from overwriting optimistic updates
  const lastQueueSubmitTimeRef = useRef<number>(0);

  useEffect(() => {
    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    if (!activeSessionId) {
      setQueuedMessages([]);
      setQueuedPendingCount(0);
      return;
    }
    // Skip refresh if we just submitted (within last 2 seconds) to prevent overwriting optimistic updates
    // The SSE event will update the state correctly
    const timeSinceLastSubmit = Date.now() - lastQueueSubmitTimeRef.current;
    if (timeSinceLastSubmit < 2000) {
      return;
    }
    void refreshQueuedMessages(activeSessionId);
  }, [sessionId, currentSession?.id, refreshQueuedMessages, windowed]);

  const rebuildConversationFromEvents = useCallback(
    (targetSessionId: string) => {
      const context = sessionContextRef.current[targetSessionId];
      if (!context) {
        return;
      }
      const start =
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now();
      const events = sessionEventsRef.current[targetSessionId] ?? [];
      const conversation = stripConversationSnapshots(buildConversationFromEvents(context, events));
      sessionContextRef.current[targetSessionId] = {
        ...context,
        sessionContext: conversation.sessionContext,
        title: conversation.title,
      };
      // Always sync to cross-window store for overlay windows and cross-window consumers
      // This must happen unconditionally so components reading from the store get updates
      useSessionConversationStore.getState().updateConversation(targetSessionId, conversation);

      // Backend manages session state via SSE
      // Only update local state if this is the currently active session in this controller
      if (sessionIdRef.current === targetSessionId) {
        // Merge tool executions: preserve existing local tools that may not have been persisted yet
        // This prevents tool pills from disappearing when session is stopped before tools are fully persisted
        setCurrentSession(prev => {
          if (!prev || prev.id !== targetSessionId) {
            return conversation;
          }
          const existingTools = prev.toolExecutions ?? [];
          const newTools = conversation.toolExecutions ?? [];

          if (newTools.length === 0 && existingTools.length > 0) {
            return {
              ...conversation,
              toolExecutions: existingTools,
            };
          }

          const newToolIds = new Set(newTools.map(t => t.id));
          // Keep existing tools that are not in the new list (weren't persisted yet)
          // Use fallback key for tools without IDs to avoid filtering them out
          const preservedTools = existingTools.filter(t => {
            const toolId = t.id || `${t.toolName}-${t.timestamp}`;
            return !newToolIds.has(toolId);
          });

          if (preservedTools.length === 0) {
            return conversation;
          }
          // Merge: new tools first (server truth), then preserved local tools
          return {
            ...conversation,
            toolExecutions: [...newTools, ...preservedTools],
          };
        });
        // Don't restore pending approvals from saved state - they should only come from SSE events
        // Restoring them causes duplicate notifications when the conversation is rebuilt (e.g., after sending a follow-up message)
      }
      const end =
        typeof performance !== 'undefined' && typeof performance.now === 'function'
          ? performance.now()
          : Date.now();
      const duration = end - start;
      if (duration > 50) {
        console.debug('[ChatDialog] Conversation rebuild duration', {
          sessionId: targetSessionId,
          eventsCount: events.length,
          durationMs: Math.round(duration),
        });
      }
    },
    [setCurrentSession]
  );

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
      lastWarningAt: 0,
    };

    if (serverLatency !== null) {
      stats.maxServerToClient = Math.max(stats.maxServerToClient, serverLatency);
    }
    if (sourceLatency !== null) {
      stats.maxSourceToClient = Math.max(stats.maxSourceToClient, sourceLatency);
    }

    // Latency warnings disabled to reduce console spam
    // const shouldWarn =
    //   (serverLatency !== null && serverLatency > 600) ||
    //   (sourceLatency !== null && sourceLatency > 1200);

    // if (shouldWarn && clientReceivedAt - stats.lastWarningAt > 5000) {
    //   console.warn('[ChatDialog] High event latency detected', {
    //     sessionId,
    //     eventType: event.type,
    //     serverLatencyMs: serverLatency ?? undefined,
    //     sourceLatencyMs: sourceLatency ?? undefined,
    //     ingestLagMs:
    //       typeof timing.ingestLagMs === 'number' && Number.isFinite(timing.ingestLagMs)
    //         ? timing.ingestLagMs
    //         : undefined,
    //   });
    //   stats.lastWarningAt = clientReceivedAt;
    // }

    sessionLatencyStatsRef.current[sessionId] = stats;
  }, []);

  const appendPendingMessages = useCallback((targetSessionId: string) => {
    if (!targetSessionId) {
      return;
    }
    const pending = pendingClientMessagesRef.current[targetSessionId];
    if (!pending || pending.length === 0) {
      return;
    }

    const existingEvents = sessionEventsRef.current[targetSessionId] ?? [];
    const existingSignatures = new Set<string>();
    const existingClientIds = new Set<string>();
    existingEvents.forEach(event => {
      if (event.kind === 'message') {
        existingSignatures.add(buildMessageSignature(event.message));
        const clientId = (event.message as any)[CLIENT_MESSAGE_ID_KEY];
        if (typeof clientId === 'string' && clientId) {
          existingClientIds.add(clientId);
        }
      }
    });

    // Find messages not yet in events and append them
    const toAppend: SessionEvent[] = [];
    const remaining: SessionMessage[] = [];

    pending.forEach(message => {
      const signature = buildMessageSignature(message);
      const clientId = ensureClientMessageId(message);

      // Skip if already in events
      if (clientId && existingClientIds.has(clientId)) {
        return;
      }
      if (existingSignatures.has(signature)) {
        return;
      }

      // Track to avoid duplicates within this batch
      existingSignatures.add(signature);
      if (clientId) {
        existingClientIds.add(clientId);
      }

      // Append to events
      toAppend.push({
        kind: 'message',
        timestamp: ensureDate(message.timestamp),
        message: {
          ...message,
          timestamp: ensureDate(message.timestamp),
        },
      });
      remaining.push(message);
    });

    // Add pending messages to session events
    if (toAppend.length > 0) {
      let currentEvents = sessionEventsRef.current[targetSessionId] ?? [];
      toAppend.forEach(event => {
        currentEvents = insertSessionEventByTimestamp(currentEvents, event);
      });
      sessionEventsRef.current[targetSessionId] = currentEvents;
    }

    if (remaining.length > 0) {
      pendingClientMessagesRef.current[targetSessionId] = remaining;
    } else {
      delete pendingClientMessagesRef.current[targetSessionId];
    }
  }, []);

  // NOTE: consumePendingClientMessage was removed because it caused a race condition on mobile.
  // See the comment in processStreamEvent for details.
  // Pending messages are now only consumed by appendPendingMessages during hydration.

  const initializeSessionFromConversation = useCallback(
    (conversation: SessionConversation, options?: { fromServer?: boolean }) => {
      const normalized = sanitizeConversationUserMessages(
        dedupeSessionToolExecutions(conversation)
      );
      const normalizedSnapshots = normalized.liveStreamSnapshots ?? undefined;

      sessionContextRef.current[normalized.id] = {
        sessionId: normalized.id,
        agentId: normalized.agentId,
        agentName: normalized.agentName,
        sessionPath: normalized.sessionPath,
        startTime: normalized.startTime,
        sessionContext: normalized.sessionContext,
        title: normalized.title,
        liveStreamSnapshots: normalizedSnapshots,
      };
      if (typeof normalized.sessionContext?.awaitingUserMessage === 'boolean') {
        awaitingUserMessageRef.current[normalized.id] =
          normalized.sessionContext.awaitingUserMessage;
        if (
          normalized.sessionContext.awaitingUserMessage &&
          sessionIdRef.current === normalized.id
        ) {
          setLoading(false);
        }
      }
      if (typeof normalized.sessionContext?.hiddenUntilUserMessage === 'boolean') {
        hiddenUntilUserMessageRef.current[normalized.id] =
          normalized.sessionContext.hiddenUntilUserMessage;
      }
      const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      if (normalized.id === activeSessionId) {
        updateAwaitingUserMessageState(normalized.id);
      }
      const events = conversationToEvents(normalized);
      sessionEventsRef.current[normalized.id] = events;
      // Only append and consume pending messages when data comes from server.
      // Local initialization (handleStream) already includes the user message in
      // the conversation, so appending would mark it as consumed prematurely.
      // This prevents messages from disappearing when server hydration races with
      // the local optimistic update.

      // Check for pending messages BEFORE appending so we know if we need to rebuild
      const hadPendingMessages =
        options?.fromServer && (pendingClientMessagesRef.current[normalized.id]?.length ?? 0) > 0;

      if (options?.fromServer) {
        appendPendingMessages(normalized.id);
      }

      // Determine which data to use for state updates:
      // - If pending messages were appended (fromServer with pending), rebuild from events to include them
      // - Otherwise, use normalized data directly (avoids redundant conversion)
      let conversationForState = normalized;
      if (hadPendingMessages) {
        // Pending messages were added to events - rebuild to include them
        const context = sessionContextRef.current[normalized.id];
        if (context) {
          const rebuiltEvents = sessionEventsRef.current[normalized.id] ?? [];
          conversationForState = buildConversationFromEvents(context, rebuiltEvents);
        }
      }
      conversationForState = stripConversationSnapshots(conversationForState);

      // Always sync to cross-window store for overlay windows
      // This ensures conversation data is available even when switching modes
      useSessionConversationStore
        .getState()
        .updateConversation(normalized.id, conversationForState);

      // Only update local state if this is the currently active session in this controller
      if (sessionIdRef.current === normalized.id) {
        setCurrentSession(prev => {
          if (!prev || prev.id !== normalized.id) {
            return conversationForState;
          }
          const prevCount = prev.messages?.length ?? 0;
          const nextCount = conversationForState.messages?.length ?? 0;
          if (options?.fromServer && prevCount > 0 && nextCount === 0) {
            return prev;
          }
          if (options?.fromServer && prevCount > nextCount) {
            const nextFinalMessageMs = resolveLatestAssistantFinalMessageMs(
              conversationForState.messages ?? []
            );
            if (nextFinalMessageMs !== null) {
              const prevHasTrailingThoughtAfterFinal = (prev.messages ?? []).some(message => {
                if (!message || message.role !== 'assistant') {
                  return false;
                }
                const metadata = asRecord(message.metadata);
                const metadataMessageType =
                  typeof metadata?.messageType === 'string'
                    ? metadata.messageType.trim().toLowerCase()
                    : '';
                const isThoughtMessage =
                  message.messageType === 'thought' ||
                  metadataMessageType === 'thought' ||
                  metadata?.isReasoning === true;
                if (!isThoughtMessage) {
                  return false;
                }
                const timestampMs = resolveTimestampMs(message.timestamp);
                return Number.isFinite(timestampMs) && timestampMs > nextFinalMessageMs;
              });
              if (prevHasTrailingThoughtAfterFinal) {
                return conversationForState;
              }
            }
            return prev;
          }
          return conversationForState;
        });
      }

      // Pending approvals are recovered from tool execution records.

      processedEventCursorsRef.current[normalized.id] = 0;
      delete liveProcessedEventBufferRef.current[normalized.id];
      delete lastLiveEventSignatureRef.current[normalized.id];
      applySnapshotsToLiveStreamStore(normalized.id, normalized.agentId, normalizedSnapshots, {
        assumeFinalized: true,
      });
      if (normalizedSnapshots && sessionContextRef.current[normalized.id]) {
        sessionContextRef.current[normalized.id] = {
          ...sessionContextRef.current[normalized.id],
          liveStreamSnapshots: undefined,
        };
      }
    },
    [
      appendPendingMessages,
      rebuildConversationFromEvents,
      applySnapshotsToLiveStreamStore,
      currentSession?.id,
      sessionId,
      updateAwaitingUserMessageState,
      windowed,
    ]
  );

  const hydrateSessionLiveStreams = useCallback(
    async (
      targetAgentId: string | null,
      targetSessionId: string | null,
      options: { force?: boolean } = {}
    ) => {
      if (!targetAgentId || !targetSessionId) {
        console.warn(`⚠️ [ChatDialog] Missing agentId or sessionId for hydration`);
        return;
      }

      const forceRefresh = options.force === true;
      const now = Date.now();
      const hydrationState = liveStreamHydrationStateRef.current[targetSessionId];
      const storeStreams = useLiveStreamStore.getState().streams[targetSessionId];
      const storeEntries = storeStreams ? Object.values(storeStreams) : [];
      const storeHasRunningStream = storeEntries.some(entry => entry.status === 'running');
      const storeHasFrames = storeEntries.some(entry => (entry.frames?.length ?? 0) > 0);
      const storeHasVisualFrames = storeEntries.some(entry =>
        (entry.frames ?? []).some(frame => frame.type === 'visual')
      );
      const storeHasVisualCandidates = storeEntries.some(entry => {
        const appId = (entry.appId || '').toLowerCase();
        if (!appId) {
          return false;
        }
        if (appId === WELL_KNOWN_APP_IDS.TERMINAL || appId === WELL_KNOWN_APP_IDS.FILE) {
          return false;
        }
        return true;
      });
      const storeLooksHealthy =
        storeEntries.length > 0 &&
        (storeHasRunningStream ||
          storeHasVisualFrames ||
          (!storeHasVisualCandidates && storeHasFrames));

      if (
        forceRefresh &&
        hydrationState?.hydratedOnce &&
        hydrationState.lastHydratedAt &&
        now - hydrationState.lastHydratedAt < FORCED_LIVE_STREAM_HYDRATION_INTERVAL_MS
      ) {
        return;
      }

      if (!forceRefresh && hydrationState?.inflight) {
        return;
      }

      if (
        !forceRefresh &&
        hydrationState?.lastHydratedAt &&
        now - hydrationState.lastHydratedAt < 1500
      ) {
        return;
      }

      const hasHydratedOnce = hydrationState?.hydratedOnce === true;
      const lastHydrationHadVisualFrames = hydrationState?.hasVisualFrames === true;
      const lastHydrationHadVisualCandidates = hydrationState?.hasVisualCandidates === true;

      if (!forceRefresh && hasHydratedOnce) {
        const haveVisualCoverage =
          storeHasVisualFrames || lastHydrationHadVisualFrames || !lastHydrationHadVisualCandidates;
        if (storeLooksHealthy && haveVisualCoverage) {
          // Skip only when we already have running streams or confirmed visual coverage.
          return;
        }
      }

      liveStreamHydrationStateRef.current[targetSessionId] = {
        inflight: true,
        lastHydratedAt: hydrationState?.lastHydratedAt ?? 0,
        hydratedOnce: hydrationState?.hydratedOnce ?? false,
        hasVisualFrames: hydrationState?.hasVisualFrames ?? storeHasVisualFrames,
        hasVisualCandidates: hydrationState?.hasVisualCandidates ?? storeHasVisualCandidates,
      };

      debugLogToMain('hydrateSessionLiveStreams:start', {
        sessionId: targetSessionId,
        agentId: targetAgentId,
        force: forceRefresh,
        storeEntries: storeEntries.length,
        storeHasRunningStream,
        storeHasFrames,
        storeHasVisualFrames,
        storeHasVisualCandidates,
        storeLooksHealthy,
      });

      let hydrationSucceeded = false;
      let hydrationHasVisualFrames = false;
      let hydrationHasVisualCandidates = false;
      let resolvedHydrationAgentId = targetAgentId;
      try {
        // Use chatAPI for context-aware routing (handles public chat without agentId)
        const response = await chatAPI.getLiveStreamSnapshots(targetSessionId, targetAgentId, {
          tail: LIVE_STREAM_HYDRATION_TAIL,
          includeSnapshots: true,
        });

        let events: LiveStream[] = Array.isArray(response?.events)
          ? response.events.map(event => event as unknown as LiveStream)
          : [];
        let snapshotValues: LiveStream[] =
          response?.snapshots && typeof response.snapshots === 'object'
            ? Object.values(response.snapshots).map(snapshot => snapshot as unknown as LiveStream)
            : [];

        let snapshotEntries = snapshotValues
          .map(snapshot => snapshotToLiveStreamEvent(snapshot, targetSessionId, targetAgentId))
          .filter((entry): entry is LiveStream => Boolean(entry));

        const countVisualFrames = (entries: LiveStream[], eventEntries: LiveStream[]): number => {
          const entryCount = entries.reduce((count, entry) => {
            return count + (entry.frames ?? []).filter(frame => frame.type === 'visual').length;
          }, 0);
          const eventCount = eventEntries.reduce((count, entry) => {
            return count + (entry.frames ?? []).filter(frame => frame.type === 'visual').length;
          }, 0);
          return entryCount + eventCount;
        };

        const countTotalFrames = (entries: LiveStream[], eventEntries: LiveStream[]): number => {
          const entryCount = entries.reduce(
            (count, entry) => count + (entry.frames?.length ?? 0),
            0
          );
          const eventCount = eventEntries.reduce(
            (count, entry) => count + (entry.frames?.length ?? 0),
            0
          );
          return entryCount + eventCount;
        };

        const candidateAgentIds = Array.from(
          new Set(
            [
              currentSession?.agentId,
              resolvedAgent?.id,
              agentId,
              ...useAgentStore.getState().agents.map(entry => entry.id),
            ].filter(
              (candidate): candidate is string =>
                typeof candidate === 'string' &&
                candidate.trim().length > 0 &&
                candidate !== targetAgentId
            )
          )
        );

        const initialVisualFrames = countVisualFrames(snapshotEntries, events);
        const initialTotalFrames = countTotalFrames(snapshotEntries, events);
        const initialTotalStreams = snapshotEntries.length + events.length;
        const shouldProbeFallbackAgents =
          (events.length === 0 && snapshotEntries.length === 0) ||
          (candidateAgentIds.length > 0 &&
            initialVisualFrames <= 2 &&
            initialTotalFrames <= 4 &&
            initialTotalStreams <= 4);

        if (shouldProbeFallbackAgents && candidateAgentIds.length > 0) {
          let bestAgentId = targetAgentId;
          let bestEvents = events;
          let bestSnapshotEntries = snapshotEntries;
          let bestVisualFrames = initialVisualFrames;
          let bestTotalFrames = initialTotalFrames;

          for (const candidateAgentId of candidateAgentIds) {
            try {
              const candidateResponse = await chatAPI.getLiveStreamSnapshots(
                targetSessionId,
                candidateAgentId,
                {
                  tail: LIVE_STREAM_HYDRATION_TAIL,
                  includeSnapshots: true,
                }
              );

              const candidateEvents: LiveStream[] = Array.isArray(candidateResponse?.events)
                ? candidateResponse.events.map(event => event as unknown as LiveStream)
                : [];
              let candidateSnapshotEntries: LiveStream[] =
                candidateResponse?.snapshots && typeof candidateResponse.snapshots === 'object'
                  ? Object.values(candidateResponse.snapshots)
                      .map(snapshot =>
                        snapshotToLiveStreamEvent(
                          snapshot as unknown as LiveStream,
                          targetSessionId,
                          candidateAgentId
                        )
                      )
                      .filter((entry): entry is LiveStream => Boolean(entry))
                  : [];

              if (candidateEvents.length === 0 && candidateSnapshotEntries.length === 0) {
                const candidateState = await chatAPI.getLiveStreamState(
                  targetSessionId,
                  candidateAgentId
                );
                if (candidateState) {
                  candidateSnapshotEntries = Object.values(candidateState)
                    .map(snapshot =>
                      snapshotToLiveStreamEvent(
                        snapshot as LiveStream,
                        targetSessionId,
                        candidateAgentId
                      )
                    )
                    .filter((entry): entry is LiveStream => Boolean(entry));
                }
              }

              const candidateVisualFrames = countVisualFrames(
                candidateSnapshotEntries,
                candidateEvents
              );
              const candidateTotalFrames = countTotalFrames(
                candidateSnapshotEntries,
                candidateEvents
              );
              const shouldReplaceBest =
                candidateVisualFrames > bestVisualFrames ||
                (candidateVisualFrames === bestVisualFrames &&
                  candidateTotalFrames > bestTotalFrames);
              if (!shouldReplaceBest) {
                continue;
              }

              bestAgentId = candidateAgentId;
              bestEvents = candidateEvents;
              bestSnapshotEntries = candidateSnapshotEntries;
              bestVisualFrames = candidateVisualFrames;
              bestTotalFrames = candidateTotalFrames;
            } catch {
              // Best-effort fallback across agents; ignore per-agent failures.
            }
          }

          if (bestAgentId !== targetAgentId) {
            resolvedHydrationAgentId = bestAgentId;
            events = bestEvents;
            snapshotEntries = bestSnapshotEntries;
            debugLogToMain('hydrateSessionLiveStreams:fallback-agent-hit', {
              sessionId: targetSessionId,
              requestedAgentId: targetAgentId,
              fallbackAgentId: bestAgentId,
              events: bestEvents.length,
              snapshots: bestSnapshotEntries.length,
              visualFrames: bestVisualFrames,
            });
          }
        }

        debugLogToMain('hydrateSessionLiveStreams:response', {
          sessionId: targetSessionId,
          agentId: targetAgentId,
          sourceAgentIds: Array.isArray((response as any)?.sourceAgentIds)
            ? (response as any).sourceAgentIds
            : [],
          events: events.length,
          snapshots: snapshotValues.length,
          snapshotEntries: snapshotEntries.length,
        });

        // Always merge persisted state.json snapshots to recover ended streams
        // (handles cases where backend returns no snapshots).
        try {
          // Use chatAPI.getLiveStreamState for proper request signing when 2FA is enabled
          const json = await chatAPI.getLiveStreamState(targetSessionId, resolvedHydrationAgentId);
          if (json) {
            const fallbackSnapshots = Object.values(json) as LiveStream[];
            if (fallbackSnapshots.length > 0) {
              const fallbackEntries = fallbackSnapshots
                .map(snapshot =>
                  snapshotToLiveStreamEvent(snapshot, targetSessionId, resolvedHydrationAgentId)
                )
                .filter((entry): entry is LiveStream => Boolean(entry));
              if (fallbackEntries.length > 0) {
                // Merge by streamId, combining fields from both sources
                // Prefer non-empty identity fields (windowName, appName) regardless of timestamp
                const mergedMap = new Map<string, LiveStream>();
                snapshotEntries.forEach(entry => mergedMap.set(entry.streamId, entry));
                fallbackEntries.forEach(entry => {
                  const existing = mergedMap.get(entry.streamId);
                  if (!existing) {
                    mergedMap.set(entry.streamId, entry);
                  } else {
                    // Field-level merge: prefer non-empty/non-placeholder values
                    const preferValue = (
                      a: string | null | undefined,
                      b: string | null | undefined,
                      placeholders: string[] = []
                    ): string | null | undefined => {
                      const isPlaceholder = (v: string | null | undefined) =>
                        !v || placeholders.some(p => p.toLowerCase() === v.toLowerCase());
                      if (a && !isPlaceholder(a)) return a;
                      if (b && !isPlaceholder(b)) return b;
                      return a ?? b;
                    };

                    // Merge frames - combine unique frames by timestamp
                    const mergedFrames = [...(existing.frames ?? [])];
                    const existingTimestamps = new Set(mergedFrames.map(f => f.timestamp));
                    (entry.frames ?? []).forEach(f => {
                      if (!existingTimestamps.has(f.timestamp)) {
                        mergedFrames.push(f);
                      }
                    });
                    mergedFrames.sort((a, b) => a.timestamp - b.timestamp);

                    mergedMap.set(entry.streamId, {
                      ...existing,
                      // Prefer non-placeholder identity values
                      windowName:
                        preferValue(existing.windowName, entry.windowName, ['window']) ?? '',
                      windowId: preferValue(existing.windowId, entry.windowId) ?? '',
                      tabId: preferValue(existing.tabId, entry.tabId) ?? undefined,
                      tabName: preferValue(existing.tabName, entry.tabName) ?? undefined,
                      appName: preferValue(existing.appName, entry.appName, ['app']) ?? '',
                      appIcon: existing.appIcon || entry.appIcon,
                      // Use newer timestamp/status
                      updatedAt: Math.max(existing.updatedAt ?? 0, entry.updatedAt ?? 0),
                      timestamp: Math.max(existing.timestamp ?? 0, entry.timestamp ?? 0),
                      status:
                        (existing.updatedAt ?? 0) >= (entry.updatedAt ?? 0)
                          ? existing.status
                          : entry.status,
                      // Merge frames
                      frames: mergedFrames,
                      // Merge annotations
                      annotations: [...(existing.annotations ?? []), ...(entry.annotations ?? [])]
                        .filter(
                          (a, i, arr) => arr.findIndex(x => x.timestamp === a.timestamp) === i
                        )
                        .sort((a, b) => a.timestamp - b.timestamp),
                    });
                  }
                });
                snapshotEntries = Array.from(mergedMap.values());
              }
            }
          }
        } catch (fallbackError) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            console.warn(
              `[ChatDialog] Fallback snapshot merge failed for ${targetSessionId}:`,
              fallbackError
            );
          }
        }

        // If backend returned no snapshots, try loading persisted state.json directly
        if (snapshotEntries.length === 0) {
          try {
            // Use chatAPI.getLiveStreamState for proper request signing when 2FA is enabled
            const json = await chatAPI.getLiveStreamState(
              targetSessionId,
              resolvedHydrationAgentId
            );
            if (json) {
              const fallbackSnapshots = Object.values(json) as LiveStream[];
              if (fallbackSnapshots.length > 0) {
                snapshotValues = fallbackSnapshots;
                snapshotEntries = fallbackSnapshots
                  .map(snapshot =>
                    snapshotToLiveStreamEvent(snapshot, targetSessionId, resolvedHydrationAgentId)
                  )
                  .filter((entry): entry is LiveStream => Boolean(entry));
              }
            }
          } catch (fallbackError) {
            if (ENABLE_SESSION_DEBUG_LOGS) {
              console.warn(
                `[ChatDialog] Fallback snapshot load failed for ${targetSessionId}:`,
                fallbackError
              );
            }
          }
        }

        if (snapshotEntries.length === 0) {
          const storeEntries = useLiveStreamStore.getState().streams[targetSessionId];
          if (storeEntries) {
            snapshotEntries = Object.values(storeEntries).map(entry => ({
              ...entry,
              status: entry.status === 'error' ? 'error' : 'ended',
              updatedAt: Date.now(),
            }));
          }
        }

        debugLogToMain('hydrateSessionLiveStreams:snapshots-resolved', {
          sessionId: targetSessionId,
          agentId: targetAgentId,
          snapshotEntries: snapshotEntries.length,
          visualFrames: snapshotEntries.filter(entry =>
            (entry.frames ?? []).some(frame => frame.type === 'visual')
          ).length,
        });

        if (snapshotEntries.length > 0) {
          hydrationHasVisualFrames =
            hydrationHasVisualFrames ||
            snapshotEntries.some(entry =>
              (entry.frames ?? []).some(frame => frame.type === 'visual')
            );
          hydrationHasVisualCandidates =
            hydrationHasVisualCandidates ||
            snapshotEntries.some(entry => {
              const appId = (entry.appId || '').toLowerCase();
              if (!appId) return false;
              return appId !== WELL_KNOWN_APP_IDS.TERMINAL && appId !== WELL_KNOWN_APP_IDS.FILE;
            });

          const hasRunningEntry = snapshotEntries.some(
            entry => entry.status !== 'ended' && entry.status !== 'error'
          );

          snapshotEntries.forEach(entry => {
            useLiveStreamStore
              .getState()
              .updateStream(targetSessionId, entry, resolvedHydrationAgentId);
          });
          hydrationSucceeded = true;

          if (hasRunningEntry) {
            // Clear any stale "ended" flag so live events aren't dropped for active sessions
            useSessionStreamingStore.setState(state => ({
              endedSessions: (() => {
                if (!state.endedSessions[targetSessionId]) {
                  return state.endedSessions;
                }
                const nextEnded = { ...state.endedSessions };
                delete nextEnded[targetSessionId];
                return nextEnded;
              })(),
            }));
          } else {
            markSessionEnded(targetSessionId);
          }
        }

        if (events.length > 0) {
          hydrationHasVisualFrames =
            hydrationHasVisualFrames ||
            events.some(ev => (ev.frames ?? []).some(frame => frame.type === 'visual'));
          hydrationHasVisualCandidates =
            hydrationHasVisualCandidates ||
            events.some(ev => {
              const appId = (ev.appId || '').toLowerCase();
              if (!appId) return false;
              return appId !== WELL_KNOWN_APP_IDS.TERMINAL && appId !== WELL_KNOWN_APP_IDS.FILE;
            });

          // Sort events by timestamp and filter valid ones
          const sortedEvents = events
            .filter(event => event && typeof event.streamId === 'string' && event.streamId.trim())
            .sort((a, b) => {
              const aTime = typeof a.timestamp === 'number' ? a.timestamp : 0;
              const bTime = typeof b.timestamp === 'number' ? b.timestamp : 0;
              return aTime - bTime;
            });

          // Use batch hydration instead of individual ingestEvent calls
          // This is much faster for large sessions (e.g., 312 events -> 1 state update vs 312)
          if (sortedEvents.length > 0) {
            useLiveStreamStore
              .getState()
              .hydrateStreams(targetSessionId, sortedEvents, resolvedHydrationAgentId);
          }
          hydrationSucceeded = true;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!message.includes('404')) {
          console.warn('⚠️ Failed to hydrate live stream snapshots:', error);
        }
      } finally {
        const postStoreEntries = Object.values(
          useLiveStreamStore.getState().streams[targetSessionId] || {}
        );
        const postHasVisualFrames = postStoreEntries.some(entry =>
          (entry.frames ?? []).some(frame => frame.type === 'visual')
        );
        const postHasVisualCandidates = postStoreEntries.some(entry => {
          const appId = (entry.appId || '').toLowerCase();
          if (!appId) return false;
          return appId !== WELL_KNOWN_APP_IDS.TERMINAL && appId !== WELL_KNOWN_APP_IDS.FILE;
        });

        debugLogToMain('hydrateSessionLiveStreams:done', {
          sessionId: targetSessionId,
          agentId: targetAgentId,
          hydrationSucceeded,
          postStoreEntries: postStoreEntries.length,
          postHasVisualFrames,
          postHasVisualCandidates,
        });

        liveStreamHydrationStateRef.current[targetSessionId] = {
          inflight: false,
          lastHydratedAt: Date.now(),
          hydratedOnce: hydrationState?.hydratedOnce === true || Boolean(hydrationSucceeded),
          hasVisualFrames:
            hydrationState?.hasVisualFrames === true ||
            hydrationHasVisualFrames ||
            postHasVisualFrames,
          hasVisualCandidates:
            hydrationState?.hasVisualCandidates === true ||
            hydrationHasVisualCandidates ||
            postHasVisualCandidates,
        };
      }
    },
    []
  );

  const forceHydrateLiveStreams = useCallback(
    (targetSessionId?: string | null, targetAgentId?: string | null) => {
      const resolvedSessionId =
        targetSessionId ?? sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      const resolvedAgentId =
        targetAgentId ?? currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
      if (!resolvedSessionId || !resolvedAgentId) {
        return;
      }
      void hydrateSessionLiveStreams(resolvedAgentId, resolvedSessionId, { force: true });
    },
    [
      agentId,
      currentSession?.agentId,
      currentSession?.id,
      hydrateSessionLiveStreams,
      resolvedAgent?.id,
      sessionId,
    ]
  );

  const deriveHistoryPaginationState = useCallback(
    (
      conversation: SessionConversation,
      current?: SessionHistoryPaginationState
    ): SessionHistoryPaginationState => {
      const context = conversation.sessionContext ?? {};
      const totalMessages =
        typeof context.totalMessages === 'number' && Number.isFinite(context.totalMessages)
          ? Math.max(0, Math.trunc(context.totalMessages))
          : (conversation.messages?.length ?? 0);
      const totalToolExecutions =
        typeof context.totalToolCalls === 'number' && Number.isFinite(context.totalToolCalls)
          ? Math.max(0, Math.trunc(context.totalToolCalls))
          : (conversation.toolExecutions?.length ?? 0);
      const loadedMessages =
        typeof context.nextMessageOffset === 'number' && Number.isFinite(context.nextMessageOffset)
          ? Math.max(0, Math.trunc(context.nextMessageOffset))
          : typeof context.loadedMessageCount === 'number' &&
              Number.isFinite(context.loadedMessageCount)
            ? Math.max(0, Math.trunc(context.loadedMessageCount))
            : (conversation.messages?.length ?? 0);
      const loadedToolExecutions =
        typeof context.nextToolExecutionOffset === 'number' &&
        Number.isFinite(context.nextToolExecutionOffset)
          ? Math.max(0, Math.trunc(context.nextToolExecutionOffset))
          : typeof context.loadedToolExecutionCount === 'number' &&
              Number.isFinite(context.loadedToolExecutionCount)
            ? Math.max(0, Math.trunc(context.loadedToolExecutionCount))
            : (conversation.toolExecutions?.length ?? 0);
      const hasOlderMessages =
        typeof context.hasOlderMessages === 'boolean'
          ? context.hasOlderMessages
          : loadedMessages < totalMessages;
      const hasOlderToolExecutions =
        typeof context.hasOlderToolExecutions === 'boolean'
          ? context.hasOlderToolExecutions
          : loadedToolExecutions < totalToolExecutions;

      return {
        loadedMessages: current ? Math.max(current.loadedMessages, loadedMessages) : loadedMessages,
        loadedToolExecutions: current
          ? Math.max(current.loadedToolExecutions, loadedToolExecutions)
          : loadedToolExecutions,
        totalMessages,
        totalToolExecutions,
        hasOlderMessages,
        hasOlderToolExecutions,
        loadingOlder: current?.loadingOlder === true,
      };
    },
    []
  );

  const hydrateRecentToolWindow = useCallback(
    async (targetSessionId: string, targetAgentId: string, { force }: { force?: boolean } = {}) => {
      if (!targetSessionId || !targetAgentId) {
        return;
      }
      const storeState = useSessionConversationStore.getState();
      const existingConversation = (
        sessionIdRef.current === targetSessionId && currentSession?.id === targetSessionId
          ? currentSession
          : storeState.getConversation(targetSessionId)
      ) as SessionConversation | null;
      if (
        force &&
        existingConversation &&
        Date.now() - (recentToolHydrationCompletedAtRef.current[targetSessionId] ?? 0) <
          RECENT_TOOL_HYDRATION_FORCE_COOLDOWN_MS
      ) {
        return;
      }
      if (!force && recentToolHydratedSessionsRef.current.has(targetSessionId)) {
        return;
      }
      if (recentToolHydrationInflightRef.current[targetSessionId]) {
        return;
      }

      recentToolHydrationInflightRef.current[targetSessionId] = true;
      try {
        logRecentChatDebug('hydrating recent tool history', {
          targetSessionId,
          targetAgentId,
          force: force === true,
        });
        const toolResult = await p1_chatTools.chat(
          {
            action: 'get',
            sessionId: targetSessionId,
            agentId: targetAgentId,
            includeMessages: false,
            includeToolExecutions: true,
            includeFullToolData: true,
            toolExecutionLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
            toolExecutionOffset: 0,
          },
          'UI: Hydrate recent tool history',
          {
            agentId: 'root-agent',
            sessionId: targetSessionId,
          }
        );
        if (!toolResult.success || !toolResult.data) {
          return;
        }

        const toolChunk = (toolResult.data as any).conversation as SessionConversation | undefined;
        if (!toolChunk) {
          return;
        }
        logRecentChatDebug('received recent tool history', {
          targetSessionId,
          toolExecutions: toolChunk.toolExecutions?.length ?? 0,
          loadedToolExecutions: toolChunk.sessionContext?.loadedToolExecutionCount,
          totalToolExecutions: toolChunk.sessionContext?.totalToolCalls,
          hasOlderToolExecutions: toolChunk.sessionContext?.hasOlderToolExecutions,
        });

        recentToolHydratedSessionsRef.current.add(targetSessionId);
        recentToolHydrationCompletedAtRef.current[targetSessionId] = Date.now();

        const baseConversation = existingConversation ?? toolChunk;

        const mergedTools = dedupeToolExecutions(
          [...(existingConversation?.toolExecutions ?? []), ...(toolChunk.toolExecutions ?? [])],
          baseConversation.sessionContext?.providerSettings?.chatProvider ?? 'unknown'
        );
        const mergedContext = mergeSessionContext(
          baseConversation.sessionContext,
          toolChunk.sessionContext
        ) ?? {
          ...(baseConversation.sessionContext ?? {}),
          ...(toolChunk.sessionContext ?? {}),
        };
        const mergedLastActivity =
          ensureDate(baseConversation.lastActivity).getTime() >=
          ensureDate(toolChunk.lastActivity).getTime()
            ? ensureDate(baseConversation.lastActivity)
            : ensureDate(toolChunk.lastActivity);

        const mergedConversation = sanitizeConversationUserMessages(
          dedupeSessionToolExecutions({
            ...baseConversation,
            title: baseConversation.title || toolChunk.title,
            lastActivity: mergedLastActivity,
            messages:
              (existingConversation?.messages?.length ?? 0) > 0
                ? existingConversation!.messages
                : (baseConversation.messages ?? []),
            toolExecutions: mergedTools,
            pausedAction: toolChunk.pausedAction ?? baseConversation.pausedAction ?? null,
            sessionContext: mergedContext,
            followUpSuggestions:
              baseConversation.followUpSuggestions ?? toolChunk.followUpSuggestions,
            bugs: baseConversation.bugs ?? toolChunk.bugs,
          })
        );
        const mergedSnapshots =
          toolChunk.liveStreamSnapshots ?? baseConversation.liveStreamSnapshots;
        if (mergedSnapshots && sessionContextRef.current[targetSessionId]) {
          sessionContextRef.current[targetSessionId] = {
            ...sessionContextRef.current[targetSessionId],
            liveStreamSnapshots: mergedSnapshots,
          };
        }

        storeState.updateConversation(targetSessionId, mergedConversation);
        if (sessionIdRef.current === targetSessionId) {
          setCurrentSession(prev =>
            prev && prev.id === targetSessionId ? mergedConversation : prev
          );
        }

        setHistoryPaginationBySession(prev => ({
          ...prev,
          [targetSessionId]: deriveHistoryPaginationState(
            mergedConversation,
            prev[targetSessionId] ?? defaultHistoryPaginationState()
          ),
        }));
      } catch (error) {
        console.warn('⚠️ Failed to hydrate recent tool history:', error);
      } finally {
        recentToolHydrationInflightRef.current[targetSessionId] = false;
      }
    },
    [currentSession, deriveHistoryPaginationState]
  );

  const hydrateSession = useCallback(
    async (targetSessionId: string, { force }: { force?: boolean } = {}) => {
      if (!targetSessionId || !agentId) {
        return;
      }
      const shouldHydrateToolsInBackground = Boolean(sessionApiConfig);

      const existingConversation = useSessionConversationStore
        .getState()
        .getConversation(targetSessionId);
      if (
        force &&
        existingConversation &&
        Date.now() - (hydrationCompletedAtRef.current[targetSessionId] ?? 0) <
          SESSION_HYDRATION_FORCE_COOLDOWN_MS
      ) {
        return;
      }

      // Skip if already hydrated and not forcing, unless the conversation store lost the entry
      if (!force && hydratedSessionsRef.current.has(targetSessionId) && existingConversation) {
        return;
      }

      // Skip if request is already inflight to prevent duplicate concurrent requests
      if (hydrationInflightRef.current[targetSessionId]) {
        return;
      }

      // Note: No delay on initial load - only retry delay for 404 cases

      // Mark as inflight
      hydrationInflightRef.current[targetSessionId] = true;
      setHydratingSession(true);
      // Note: Don't activate stop latch here. Historical sessions don't need a stop button,
      // and active sessions will get stopAvailable=true from isChatActive or SSE state.
      // Calling activateStopLatch() here caused a momentary flash of the stop button when
      logRecentChatDebug('hydrating session history', {
        sessionId: targetSessionId,
        targetAgentId: agentId,
        includeMessages: true,
        includeToolExecutions: !shouldHydrateToolsInBackground,
        force: force === true,
        executionAgentId: 'root-agent',
      });
      // reopening any session (including historical ones).

      try {
        // Use p1_system_chat tool with 'get' action (HTTP route was removed)
        const result = await p1_chatTools.chat(
          {
            action: 'get',
            sessionId: targetSessionId,
            agentId,
            includeMessages: true,
            includeToolExecutions: !shouldHydrateToolsInBackground,
            includeFullToolData: true,
            messageLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
            messageOffset: 0,
            ...(!shouldHydrateToolsInBackground
              ? {
                  toolExecutionLimit: INITIAL_SESSION_HISTORY_PAGE_SIZE,
                  toolExecutionOffset: 0,
                }
              : {}),
          },
          'UI: Hydrate session history',
          {
            agentId: 'root-agent',
            sessionId: targetSessionId,
          }
        );
        if (result.success && result.data) {
          const conversation = (result.data as any).conversation as SessionConversation | undefined;
          if (conversation) {
            logRecentChatDebug('received session history', {
              sessionId: targetSessionId,
              messageCount: conversation.messages?.length ?? 0,
              toolExecutionCount: conversation.toolExecutions?.length ?? 0,
              loadedMessages: conversation.sessionContext?.loadedMessageCount,
              totalMessages: conversation.sessionContext?.totalMessages,
              hasOlderMessages: conversation.sessionContext?.hasOlderMessages,
              loadedToolExecutions: conversation.sessionContext?.loadedToolExecutionCount,
              totalToolExecutions: conversation.sessionContext?.totalToolCalls,
              hasOlderToolExecutions: conversation.sessionContext?.hasOlderToolExecutions,
            });
            hydratedSessionsRef.current.add(targetSessionId);
            hydrationRetryAttemptsRef.current[targetSessionId] = 0;
            hydrationCompletedAtRef.current[targetSessionId] = Date.now();
            initializeSessionFromConversation(conversation, { fromServer: true });
            setHistoryPaginationBySession(prev => ({
              ...prev,
              [targetSessionId]: deriveHistoryPaginationState(
                conversation,
                prev[targetSessionId] ?? defaultHistoryPaginationState()
              ),
            }));
            const streamsAgentId = conversation.agentId ?? agentId;
            if (streamsAgentId) {
              void hydrateSessionLiveStreams(streamsAgentId, targetSessionId);
              if (shouldHydrateToolsInBackground) {
                void hydrateRecentToolWindow(targetSessionId, streamsAgentId, { force });
              }
            }
          } else {
            const resultRecord = result.data as unknown as Record<string, unknown>;
            logRecentChatDebug('hydrate returned success without conversation payload', {
              sessionId: targetSessionId,
              resultKeys: Object.keys(resultRecord),
            });
          }
        } else {
          logRecentChatDebug('hydrate returned no data', {
            sessionId: targetSessionId,
            success: result.success,
            hasData: Boolean(result.data),
            error: result.error ?? null,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes('404') || message.includes('not found')) {
          // Session not yet persisted; allow future attempts
          hydratedSessionsRef.current.delete(targetSessionId);
          recentToolHydratedSessionsRef.current.delete(targetSessionId);
          const currentAttempts = hydrationRetryAttemptsRef.current[targetSessionId] ?? 0;
          if (currentAttempts < 10) {
            hydrationRetryAttemptsRef.current[targetSessionId] = currentAttempts + 1;
            const retryDelay = Math.min(4000, 600 * (currentAttempts + 1));
            setTimeout(() => {
              void hydrateSession(targetSessionId, { force: true });
            }, retryDelay);
          }
          return;
        }

        // Handle 502/500 errors - don't retry tunnel errors, just wait for next poll
        const is5xxError =
          message.includes('502') || message.includes('500') || message.includes('Bad Gateway');
        if (is5xxError) {
          hydratedSessionsRef.current.delete(targetSessionId);
          hydrationRetryAttemptsRef.current[targetSessionId] = 0;
          return;
        }

        console.warn('⚠️ Failed to hydrate session history:', error);
      } finally {
        // Always clear inflight flag when request completes
        hydrationInflightRef.current[targetSessionId] = false;
        const anyHydrating = Object.values(hydrationInflightRef.current).some(Boolean);
        setHydratingSession(anyHydrating);
      }
    },
    [
      agentId,
      deriveHistoryPaginationState,
      hydrateRecentToolWindow,
      hydrateSessionLiveStreams,
      initializeSessionFromConversation,
      sessionApiConfig,
    ]
  );

  const loadOlderHistory = useCallback(async () => {
    const targetSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId || !targetAgentId) {
      return;
    }

    const currentPaging =
      historyPaginationBySession[targetSessionId] ?? defaultHistoryPaginationState();
    const shouldLoadMessages = currentPaging.hasOlderMessages;
    const shouldLoadTools = currentPaging.hasOlderToolExecutions;

    if (currentPaging.loadingOlder || (!shouldLoadMessages && !shouldLoadTools)) {
      return;
    }

    logRecentChatDebug('Loading older history', {
      sessionId: targetSessionId,
      targetAgentId,
      shouldLoadMessages,
      shouldLoadTools,
      executionAgentId: 'root-agent',
    });
    setHistoryPaginationBySession(prev => ({
      ...prev,
      [targetSessionId]: {
        ...(prev[targetSessionId] ?? defaultHistoryPaginationState()),
        loadingOlder: true,
      },
    }));

    try {
      const result = await p1_chatTools.chat(
        {
          action: 'get',
          sessionId: targetSessionId,
          agentId: targetAgentId,
          includeMessages: shouldLoadMessages,
          includeToolExecutions: shouldLoadTools,
          includeFullToolData: true,
          ...(shouldLoadMessages
            ? {
                messageLimit: OLDER_SESSION_HISTORY_PAGE_SIZE,
                messageOffset: currentPaging.loadedMessages,
              }
            : {}),
          ...(shouldLoadTools
            ? {
                toolExecutionLimit: OLDER_SESSION_HISTORY_PAGE_SIZE,
                toolExecutionOffset: currentPaging.loadedToolExecutions,
              }
            : {}),
        },
        'UI: Load older session history',
        {
          agentId: 'root-agent',
          sessionId: targetSessionId,
        }
      );
      if (!result.success || !result.data) {
        return;
      }

      const olderChunk = (result.data as any).conversation as SessionConversation | undefined;
      if (!olderChunk) {
        return;
      }

      const storeState = useSessionConversationStore.getState();
      const existingConversation = (
        sessionIdRef.current === targetSessionId && currentSession?.id === targetSessionId
          ? currentSession
          : storeState.getConversation(targetSessionId)
      ) as SessionConversation | null;
      const baseConversation = existingConversation ?? olderChunk;

      const buildMessageKey = (message: SessionMessage): string => {
        const timestamp = ensureDate(message.timestamp).getTime();
        const toolUseId = typeof message.toolUseId === 'string' ? message.toolUseId : '';
        const content =
          typeof message.content === 'string' ? message.content : String(message.content ?? '');
        const explicitId =
          typeof (message as { id?: string }).id === 'string'
            ? ((message as { id?: string }).id as string)
            : '';
        return `${message.role}:${timestamp}:${toolUseId}:${explicitId}:${content}`;
      };
      const buildToolKey = (tool: ToolExecutionRecord): string => {
        if (typeof tool.id === 'string' && tool.id.trim().length > 0) {
          return `id:${tool.id.trim()}`;
        }
        return `${tool.toolName}:${ensureDate(tool.timestamp).getTime()}`;
      };

      const existingMessages = existingConversation?.messages ?? [];
      const seenMessageKeys = new Set(existingMessages.map(buildMessageKey));
      const olderMessages = (olderChunk.messages ?? []).filter(message => {
        const key = buildMessageKey(message);
        if (seenMessageKeys.has(key)) {
          return false;
        }
        seenMessageKeys.add(key);
        return true;
      });

      const existingTools = existingConversation?.toolExecutions ?? [];
      const seenToolKeys = new Set(existingTools.map(buildToolKey));
      const olderTools = (olderChunk.toolExecutions ?? []).filter(tool => {
        const key = buildToolKey(tool);
        if (seenToolKeys.has(key)) {
          return false;
        }
        seenToolKeys.add(key);
        return true;
      });

      const mergedMessages = [...olderMessages, ...existingMessages];
      const mergedTools = dedupeToolExecutions(
        [...olderTools, ...existingTools],
        baseConversation.sessionContext?.providerSettings?.chatProvider ?? 'unknown'
      );
      const mergedContext = mergeSessionContext(
        baseConversation.sessionContext,
        olderChunk.sessionContext
      ) ?? {
        ...(baseConversation.sessionContext ?? {}),
        ...(olderChunk.sessionContext ?? {}),
      };
      const mergedLastActivity =
        ensureDate(baseConversation.lastActivity).getTime() >=
        ensureDate(olderChunk.lastActivity).getTime()
          ? ensureDate(baseConversation.lastActivity)
          : ensureDate(olderChunk.lastActivity);

      const mergedConversation = sanitizeConversationUserMessages(
        dedupeSessionToolExecutions({
          ...baseConversation,
          title: baseConversation.title || olderChunk.title,
          lastActivity: mergedLastActivity,
          messages: mergedMessages,
          toolExecutions: mergedTools,
          pausedAction: null,
          sessionContext: mergedContext,
          followUpSuggestions:
            baseConversation.followUpSuggestions ?? olderChunk.followUpSuggestions,
          bugs: baseConversation.bugs ?? olderChunk.bugs,
        })
      );
      const mergedSnapshots =
        olderChunk.liveStreamSnapshots ?? baseConversation.liveStreamSnapshots;

      const existingEvents = sessionEventsRef.current[targetSessionId] ?? [];
      const olderEvents = conversationToEvents(olderChunk);
      const seenEventMessages = new Set(
        existingEvents
          .filter(event => event.kind === 'message')
          .map(event => buildMessageKey(event.message))
      );
      const seenEventTools = new Set(
        existingEvents
          .filter(event => event.kind === 'tool_snapshot')
          .map(event => buildToolKey(event.record))
      );
      let mergedEvents = existingEvents;
      olderEvents.forEach(event => {
        if (event.kind === 'message') {
          const key = buildMessageKey(event.message);
          if (seenEventMessages.has(key)) {
            return;
          }
          seenEventMessages.add(key);
          mergedEvents = insertSessionEventByTimestamp(mergedEvents, event);
          return;
        }
        if (event.kind === 'tool_snapshot') {
          const key = buildToolKey(event.record);
          if (seenEventTools.has(key)) {
            return;
          }
          seenEventTools.add(key);
          mergedEvents = insertSessionEventByTimestamp(mergedEvents, event);
          return;
        }
      });
      sessionEventsRef.current[targetSessionId] = mergedEvents;

      const context = sessionContextRef.current[targetSessionId];
      if (context) {
        sessionContextRef.current[targetSessionId] = {
          ...context,
          sessionContext: mergedConversation.sessionContext,
          title: mergedConversation.title,
          liveStreamSnapshots: mergedSnapshots,
        };
      }

      storeState.updateConversation(targetSessionId, mergedConversation);
      if (sessionIdRef.current === targetSessionId) {
        setCurrentSession(prev =>
          prev && prev.id === targetSessionId ? mergedConversation : prev
        );
      }

      setHistoryPaginationBySession(prev => ({
        ...prev,
        [targetSessionId]: {
          ...deriveHistoryPaginationState(
            mergedConversation,
            prev[targetSessionId] ?? defaultHistoryPaginationState()
          ),
          loadingOlder: false,
        },
      }));
    } catch (error) {
      console.warn('⚠️ Failed to load older session history:', error);
    } finally {
      setHistoryPaginationBySession(prev => ({
        ...prev,
        [targetSessionId]: {
          ...(prev[targetSessionId] ?? defaultHistoryPaginationState()),
          loadingOlder: false,
        },
      }));
    }
  }, [
    agentId,
    currentSession,
    deriveHistoryPaginationState,
    historyPaginationBySession,
    resolvedAgent?.id,
    sessionId,
  ]);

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

  // Voice WebSocket can create a session before the UI has started streaming.
  // Adopt that ID immediately so history is hydrated and SSE subscription is established.
  const syncSessionId = useCallback(
    (nextSessionId: string) => {
      const trimmed = normalizeSessionId(nextSessionId);
      if (!trimmed) {
        return;
      }

      const currentKnownId = sessionIdRef.current ?? sessionId ?? null;
      if (currentKnownId === trimmed) {
        return;
      }

      sessionIdRef.current = trimmed;
      setSessionId(trimmed);
      if (currentSession?.id && normalizeSessionId(currentSession.id) !== trimmed) {
        setCurrentSession(null);
        setStreamingOutput('');
        syntheticFillerTextRef.current = null;
        streamingBufferRef.current = '';
      }

      const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
      if (targetAgentId && !sessionEventsManager.isSubscribed(trimmed)) {
        sessionEventsManager.subscribeToSession(trimmed, targetAgentId).catch(error => {
          console.warn('[ChatDialogController] Failed to subscribe after voice session_created', {
            trimmed,
            targetAgentId,
            error,
          });
        });
      }

      void hydrateSession(trimmed, { force: true });
      if (targetAgentId) {
        void hydrateSessionLiveStreams(targetAgentId, trimmed, { force: false });
      }
    },
    [
      agentId,
      currentSession?.agentId,
      hydrateSession,
      hydrateSessionLiveStreams,
      normalizeSessionId,
      resolvedAgent?.id,
      sessionId,
      windowed,
    ]
  );

  // Ensure a chat session exists before starting voice mode.
  const ensureSessionForVoice = useCallback(async (): Promise<string | null> => {
    const existing =
      normalizeSessionId(sessionIdRef.current) ??
      normalizeSessionId(sessionId) ??
      normalizeSessionId(currentSession?.id) ??
      normalizeSessionId(initialSession?.id) ??
      null;
    if (existing) {
      const shouldAdopt = sessionIdRef.current !== existing || !sessionId;
      if (shouldAdopt) {
        sessionIdRef.current = existing;
        if (!sessionId) {
          setSessionId(existing);
        }
        const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
        if (targetAgentId && !sessionEventsManager.isSubscribed(existing)) {
          sessionEventsManager.subscribeToSession(existing, targetAgentId).catch(error => {
            console.warn('[ensureSessionForVoice] Failed to subscribe to existing session', {
              trimmedExisting: existing,
              targetAgentId,
              error,
            });
          });
        }
        void hydrateSession(existing, { force: true });
        if (targetAgentId) {
          void hydrateSessionLiveStreams(targetAgentId, existing, { force: false });
        }
      }
      return existing;
    }
    if (!agentId) {
      return null;
    }

    try {
      const isRemoteChat = !!sessionApiConfig?.buildInitSessionPath;
      let init: { success?: boolean; sessionId?: string; prewarmed?: boolean };

      if (isRemoteChat) {
        init = await chatAPI.initSession({
          agentId,
          context: normalizedSessionContext ?? undefined,
          userInitiated: true,
        });
      } else {
        init = await typedApi.post(
          '/agents/{agentId}/sessions/init',
          normalizedSessionContext
            ? { context: normalizedSessionContext, userInitiated: true }
            : { userInitiated: true },
          { params: { agentId } }
        );
      }

      const newSessionId =
        init && typeof init.sessionId === 'string' && init.sessionId.trim().length > 0
          ? init.sessionId.trim()
          : null;

      if (!newSessionId) {
        console.error('❌ [ensureSessionForVoice] Session init failed:', init);
        return null;
      }

      sessionIdRef.current = newSessionId;
      setSessionId(newSessionId);

      // Register prewarmed sessions without forcing streaming.
      // Streaming/loading should only start once we see real message/tool activity.
      markSessionActive(newSessionId, {
        agentId,
        agentName: resolvedAgent?.name ?? agentId,
        title: resolvedAgent?.name || agentId,
        provider:
          normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ?? undefined,
        lastActivity: Date.now(),
        isStreaming: false,
        prewarm: init?.prewarmed === true,
      });

      // Clear any stale cached conversation data for this session ID
      // (warm sessions may reuse IDs, so the store might have old data)
      useSessionConversationStore.getState().clearConversation(newSessionId);

      const baseSession: SessionConversation = {
        id: newSessionId,
        agentId,
        agentName: resolvedAgent?.name ?? agentId,
        sessionPath: '',
        startTime: new Date(),
        lastActivity: new Date(),
        title: '',
        messages: [],
        toolExecutions: [],
        pausedAction: null,
        sessionContext: {
          providerSettings: {
            chatProvider:
              normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ?? undefined,
            chatModel: resolvedAgent?.providerSettings?.chatModel ?? undefined,
            visionProvider: resolvedAgent?.providerSettings?.visionProvider ?? undefined,
            visionModel: resolvedAgent?.providerSettings?.visionModel ?? undefined,
          },
        },
      };

      initializeSessionFromConversation(baseSession);

      // Subscribe and hydrate streams for the new session
      if (!sessionEventsManager.isSubscribed(newSessionId)) {
        sessionEventsManager.subscribeToSession(newSessionId, agentId).catch(error => {
          console.warn('[ensureSessionForVoice] Failed to subscribe to session events', {
            newSessionId,
            agentId,
            error,
          });
        });
      }
      void hydrateSession(newSessionId, { force: true });
      void hydrateSessionLiveStreams(agentId, newSessionId, { force: false });

      return newSessionId;
    } catch (error) {
      console.error('❌ [ensureSessionForVoice] Failed to init session for voice mode:', error);
      return null;
    }
  }, [
    agentId,
    currentSession?.id,
    hydrateSessionLiveStreams,
    initialSession?.id,
    normalizedSessionContext,
    resolvedAgent?.name,
    resolvedAgent?.providerSettings?.chatModel,
    resolvedAgent?.providerSettings?.chatProvider,
    resolvedAgent?.providerSettings?.visionModel,
    resolvedAgent?.providerSettings?.visionProvider,
    sessionApiConfig?.buildInitSessionPath,
    sessionId,
    windowed,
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

  const resolveStopChatPath = useCallback(
    (targetSessionId: string, targetAgentId: string | null): string | null => {
      if (!targetSessionId) {
        return null;
      }
      const builder = sessionApiConfig?.buildStopChatPath;
      if (builder && targetAgentId) {
        try {
          const overridePath = builder(targetSessionId, targetAgentId);
          if (overridePath && typeof overridePath === 'string') {
            return overridePath;
          }
        } catch (error) {
          console.warn('⚠️ Failed to resolve custom stop chat path:', error);
        }
      }
      // Default to internal desktop API path
      const encodedSessionId = encodeURIComponent(targetSessionId);
      if (targetAgentId) {
        return `/chats/${encodedSessionId}/stop?agentId=${encodeURIComponent(targetAgentId)}`;
      }
      return `/chats/${encodedSessionId}/stop`;
    },
    [sessionApiConfig]
  );

  const agentSystemPrompt = useMemo(() => {
    if (!resolvedApiAgent) {
      return '';
    }
    const prompt =
      typeof resolvedApiAgent.systemPrompt === 'string' ? resolvedApiAgent.systemPrompt : '';
    return prompt.trim();
  }, [resolvedApiAgent]);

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

  // Fetch suggested phrases when agent changes (stored in separate file by finalize)
  useEffect(() => {
    const targetAgentId = resolvedAgent?.id;
    if (!targetAgentId || !isOpen) {
      return;
    }
    // Don't fetch for public/remote chat modes
    if (
      typeof window !== 'undefined' &&
      ((window as any).__CHAT_MODE__ === 'public' ||
        /public-chats|remote-access\/user\/chat|remote-access\/public/i.test(
          window.location?.pathname ?? ''
        ))
    ) {
      return;
    }
    void fetchSuggestedPhrases(targetAgentId).then(phrases => {
      if (phrases) {
        setSuggestedPhrases(phrases);
      }
    });
  }, [resolvedAgent?.id, isOpen]);

  // When session changes, reset session-scoped proactive phrase cache.
  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? currentSession?.id ?? storeSessionKey;
    if (targetSessionId === proactivePhraseSessionRef.current) {
      return;
    }
    proactivePhraseSessionRef.current = targetSessionId ?? null;
    // Keep current phrases visible while the next request resolves.
  }, [currentSession?.id, sessionId, storeSessionKey]);

  useEffect(() => {
    if (isOpen) {
      return;
    }
    proactivePhraseSessionsRequestedRef.current.clear();
    proactivePhraseSessionRef.current = null;
  }, [isOpen]);

  // Generate personalized command phrases on chat-open when Proactive Autopilot is enabled.
  useEffect(() => {
    if (!isOpen || !proactiveAgentModeEnabled || autoLaunch) {
      return;
    }
    // Local desktop only for now; remote chat routes do not expose this endpoint.
    if (sessionApiConfig?.buildInitSessionPath) {
      return;
    }
    // Skip task-scoped contexts; only run for manual chat opens.
    const rawFilterTags = Array.isArray(examplePhraseTagFilter)
      ? examplePhraseTagFilter
      : typeof examplePhraseTagFilter === 'string'
        ? [examplePhraseTagFilter]
        : [];
    const normalizedFilterTags = rawFilterTags
      .map(tag => (typeof tag === 'string' ? tag.trim().toLowerCase() : ''))
      .filter(Boolean);
    const isTaskScopedContext = normalizedFilterTags.some(tag => tag.includes('task'));
    const taskBackedSessionIds = [
      sessionIdRef.current,
      sessionId,
      currentSession?.id,
      initialSession?.id,
      storeSessionKey,
    ];
    const isTaskBackedSession =
      isTaskScopedContext ||
      currentSession?.sessionContext?.channel === 'task' ||
      initialSession?.sessionContext?.channel === 'task' ||
      taskBackedSessionIds.some(candidate => isTaskBackedSessionId(candidate));
    if (isTaskBackedSession) {
      return;
    }

    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
    const targetAgentId = resolvedAgent?.id ?? currentSession?.agentId ?? agentId ?? null;
    if (!targetAgentId) {
      return;
    }
    const tagKey = normalizedFilterTags.join('|') || 'all';
    const requestKey = `${PROACTIVE_PHRASE_CACHE_VERSION}::${targetSessionId ?? `new:${targetAgentId}`}::${tagKey}`;
    const agentScopedKey = `${PROACTIVE_PHRASE_CACHE_VERSION}::agent:${targetAgentId}::${tagKey}`;
    const staleExactCached = proactivePhraseCacheRef.current.get(requestKey);
    const normalizePhraseEntries = (
      preferred?: Array<{ phrase: string; tags?: string[] }> | null,
      fallback?: Array<{ phrase: string; tags?: string[] }> | null
    ): Array<{ phrase: string; tags?: string[] }> => {
      const seen = new Set<string>();
      const out: Array<{ phrase: string; tags?: string[] }> = [];
      const add = (entries?: Array<{ phrase: string; tags?: string[] }> | null) => {
        if (!entries) {
          return;
        }
        for (const entry of entries) {
          if (out.length >= PROACTIVE_PHRASE_TARGET_COUNT) {
            break;
          }
          const phrase = typeof entry?.phrase === 'string' ? entry.phrase.trim() : '';
          if (!phrase) {
            continue;
          }
          const key = phrase.toLowerCase();
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          out.push({
            phrase,
            tags: Array.isArray(entry?.tags) ? entry.tags : undefined,
          });
        }
      };
      add(preferred);
      add(fallback);
      return out.slice(0, PROACTIVE_PHRASE_TARGET_COUNT);
    };
    const resolveCachedFallbackPhrases = (): Array<{ phrase: string; tags?: string[] }> | null => {
      if (staleExactCached && staleExactCached.phrases.length > 0) {
        return normalizePhraseEntries(staleExactCached.phrases);
      }
      const requestedTagKey = normalizedFilterTags.join('|') || 'all';
      let latest: Array<{ phrase: string; tags?: string[] }> | null = null;
      let latestUpdatedAt = Number.NEGATIVE_INFINITY;
      for (const [key, value] of proactivePhraseCacheRef.current) {
        if (!value || value.phrases.length === 0) {
          continue;
        }
        if (!key.endsWith(`::${requestedTagKey}`)) {
          continue;
        }
        if (value.updatedAt > latestUpdatedAt) {
          latestUpdatedAt = value.updatedAt;
          latest = value.phrases;
        }
      }
      return normalizePhraseEntries(latest);
    };
    const cached = proactivePhraseCacheRef.current.get(requestKey);
    if (cached && cached.phrases.length > 0) {
      const normalizedCached = normalizePhraseEntries(cached.phrases);
      setProactiveExamplePhrases(normalizedCached);
      setProactivePhraseOrderMode('prioritize');
      proactivePhraseSessionsRequestedRef.current.add(requestKey);
      if (normalizedCached.length >= PROACTIVE_PHRASE_TARGET_COUNT) {
        return;
      }
    }
    const agentScopedCached = proactivePhraseCacheRef.current.get(agentScopedKey);
    if (agentScopedCached && agentScopedCached.phrases.length > 0) {
      const normalizedAgentCached = normalizePhraseEntries(agentScopedCached.phrases);
      if (normalizedAgentCached.length > 0) {
        setProactiveExamplePhrases(normalizedAgentCached);
        setProactivePhraseOrderMode('prioritize');
      }
    }
    const fallbackCachedPhrases = resolveCachedFallbackPhrases();
    if (fallbackCachedPhrases && fallbackCachedPhrases.length > 0) {
      setProactiveExamplePhrases(fallbackCachedPhrases);
      setProactivePhraseOrderMode('prioritize');
    }
    if (proactivePhraseSessionsRequestedRef.current.has(requestKey)) {
      return;
    }

    const proactivePhraseTags = Array.from(
      new Set(
        ['suggested', 'proactive', ...rawFilterTags]
          .map(tag => (typeof tag === 'string' ? tag.trim() : ''))
          .filter(Boolean)
      )
    );
    let requestStarted = false;
    let idleCallbackId: number | null = null;
    const runProactivePhraseFetch = () => {
      requestStarted = true;
      proactivePhraseSessionsRequestedRef.current.add(requestKey);
      void chatAPI
        .getProactiveExamplePhrases(targetSessionId, {
          agentId: targetAgentId,
          limit: PROACTIVE_PHRASE_TARGET_COUNT,
        })
        .then(response => {
          const phrases = Array.isArray(response?.phrases)
            ? response.phrases
                .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
                .filter((phrase): phrase is string => phrase.length > 0)
            : [];
          const generatedEntries = normalizePhraseEntries(
            phrases.map(phrase => ({
              phrase,
              tags: proactivePhraseTags,
            })),
            fallbackCachedPhrases
          );
          if (generatedEntries.length === 0) {
            if (fallbackCachedPhrases && fallbackCachedPhrases.length > 0) {
              setProactiveExamplePhrases(fallbackCachedPhrases);
              setProactivePhraseOrderMode('prioritize');
              proactivePhraseCacheRef.current.set(requestKey, {
                updatedAt: Date.now(),
                phrases: fallbackCachedPhrases,
              });
              proactivePhraseCacheRef.current.set(agentScopedKey, {
                updatedAt: Date.now(),
                phrases: fallbackCachedPhrases,
              });
            }
            return;
          }
          setProactiveExamplePhrases(generatedEntries);
          setProactivePhraseOrderMode('prioritize');
          proactivePhraseCacheRef.current.set(requestKey, {
            updatedAt: Date.now(),
            phrases: generatedEntries,
          });
          proactivePhraseCacheRef.current.set(agentScopedKey, {
            updatedAt: Date.now(),
            phrases: generatedEntries,
          });
        })
        .catch(error => {
          console.warn('[ChatDialogController] Failed to fetch proactive example phrases:', error);
          if (fallbackCachedPhrases && fallbackCachedPhrases.length > 0) {
            setProactiveExamplePhrases(fallbackCachedPhrases);
            setProactivePhraseOrderMode('prioritize');
            proactivePhraseCacheRef.current.set(requestKey, {
              updatedAt: Date.now(),
              phrases: fallbackCachedPhrases,
            });
            proactivePhraseCacheRef.current.set(agentScopedKey, {
              updatedAt: Date.now(),
              phrases: fallbackCachedPhrases,
            });
          }
        });
    };
    const timerId = window.setTimeout(() => {
      const requestIdle = (window as any).requestIdleCallback as
        | ((cb: () => void, options?: { timeout?: number }) => number)
        | undefined;
      if (typeof requestIdle === 'function') {
        idleCallbackId = requestIdle(
          () => {
            idleCallbackId = null;
            runProactivePhraseFetch();
          },
          { timeout: 600 }
        );
        return;
      }
      runProactivePhraseFetch();
    }, PROACTIVE_PHRASE_FETCH_DELAY_MS);

    return () => {
      window.clearTimeout(timerId);
      if (idleCallbackId != null) {
        const cancelIdle = (window as any).cancelIdleCallback as ((id: number) => void) | undefined;
        cancelIdle?.(idleCallbackId);
      }
      if (!requestStarted) {
        proactivePhraseSessionsRequestedRef.current.delete(requestKey);
      }
    };
  }, [
    autoLaunch,
    agentId,
    currentSession?.agentId,
    currentSession?.id,
    examplePhraseTagFilter,
    isOpen,
    initialSession?.id,
    initialSession?.sessionContext?.channel,
    proactiveAgentModeEnabled,
    currentSession?.sessionContext?.channel,
    resolvedAgent?.id,
    sessionApiConfig?.buildInitSessionPath,
    sessionId,
    storeSessionKey,
  ]);

  const normalizedExamplePhrases = useMemo<ExamplePhraseWithTags[]>(() => {
    // Merge static/session suggestions first, then append proactive phrases.
    // This keeps existing examples and adds proactive entries after them.
    const proactivePhrases = normalizeExamplePhraseList(proactiveExamplePhrases as any);
    const staticPhrases = normalizeExamplePhraseList(resolvedAgent?.examplePhrases as any);
    const fetchedSuggestedPhrases = normalizeExamplePhraseList(
      suggestedPhrases?.examplePhrases as any
    );
    // Deduplicate by phrase text.
    const seenPhrases = new Set<string>();
    const combined: ExamplePhraseWithTags[] = [];
    for (const phrase of fetchedSuggestedPhrases) {
      const key = phrase.phrase.toLowerCase().trim();
      if (!seenPhrases.has(key)) {
        seenPhrases.add(key);
        combined.push(phrase);
      }
    }
    for (const phrase of staticPhrases) {
      const key = phrase.phrase.toLowerCase().trim();
      if (!seenPhrases.has(key)) {
        seenPhrases.add(key);
        combined.push(phrase);
      }
    }
    for (const phrase of proactivePhrases) {
      const key = phrase.phrase.toLowerCase().trim();
      if (!seenPhrases.has(key)) {
        seenPhrases.add(key);
        combined.push(phrase);
      }
    }
    return combined;
  }, [proactiveExamplePhrases, resolvedAgent?.examplePhrases, suggestedPhrases?.examplePhrases]);

  // Lightweight poll to reconcile missed live stream updates (e.g., SSE hiccups or other clients).
  // More aggressive when streams have placeholder values that need resolution.
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const targetSessionId = sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
    const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId || !targetAgentId) {
      return;
    }

    // Check if any running stream has placeholder identity values
    const hasPlaceholderStreams = (): boolean => {
      const storeStreams = useLiveStreamStore.getState().streams[targetSessionId];
      if (!storeStreams) return false;
      const placeholders = ['window', 'app', 'stream', 'terminal'];
      return Object.values(storeStreams).some(
        s =>
          s.status === 'running' &&
          (placeholders.includes((s.windowName ?? '').toLowerCase()) ||
            !s.windowName ||
            s.windowName.trim() === '')
      );
    };

    const interval = window.setInterval(() => {
      // Force refresh if we have placeholder values that need resolution
      const shouldForce = hasPlaceholderStreams();
      void hydrateSessionLiveStreams(targetAgentId, targetSessionId, { force: shouldForce });
    }, 5000);

    return () => {
      window.clearInterval(interval);
    };
  }, [
    isOpen,
    sessionId,
    currentSession?.id,
    currentSession?.agentId,
    storeSessionKey,
    agentId,
    resolvedAgent?.id,
    hydrateSessionLiveStreams,
  ]);

  const filteredExamplePhrases = useMemo<ExamplePhraseWithTags[]>(() => {
    if (!examplePhraseTagFilter) {
      return normalizedExamplePhrases;
    }
    const filtered = filterExamplePhrasesByTags(normalizedExamplePhrases, examplePhraseTagFilter);
    // If tag filters over-restrict and produce an empty list, fall back to full examples.
    return filtered.length > 0 ? filtered : normalizedExamplePhrases;
  }, [normalizedExamplePhrases, examplePhraseTagFilter]);

  const examplePhrases = useMemo(() => {
    const seen = new Set<string>();
    const selected: ExamplePhraseWithTags[] = [];
    const proactive = filteredExamplePhrases.filter(
      phrase =>
        Array.isArray(phrase.tags) &&
        phrase.tags.some(tag => typeof tag === 'string' && tag.trim().toLowerCase() === 'proactive')
    );
    const nonProactive = filteredExamplePhrases.filter(phrase => !proactive.includes(phrase));
    const unfilteredNonProactive = normalizedExamplePhrases.filter(
      phrase =>
        !(
          Array.isArray(phrase.tags) &&
          phrase.tags.some(
            tag => typeof tag === 'string' && tag.trim().toLowerCase() === 'proactive'
          )
        )
    );

    const pushUnique = (entries: ExamplePhraseWithTags[]) => {
      for (const entry of entries) {
        const key = entry.phrase.trim().toLowerCase();
        if (!key || seen.has(key)) {
          continue;
        }
        seen.add(key);
        selected.push(entry);
      }
    };

    if (proactivePhraseOrderMode === 'prioritize') {
      pushUnique(proactive);
      pushUnique(nonProactive);
    } else {
      // Lazy-generated proactive phrases are appended.
      pushUnique(nonProactive);
      pushUnique(proactive);
    }

    // Backfill to minimum target when filters/payload are sparse.
    if (selected.length < PROACTIVE_PHRASE_TARGET_COUNT) {
      pushUnique(unfilteredNonProactive);
    }

    return examplePhrasesToStrings(selected);
  }, [filteredExamplePhrases, normalizedExamplePhrases, proactivePhraseOrderMode]);

  useEffect(() => {
    if (!isOpen) {
      forkHydratedRef.current = false;
      setForkedFromSessionId(forkSessionId ?? null);
    }
  }, [isOpen, forkSessionId]);

  useEffect(() => {
    const wasOpen = previousIsOpenRef.current;
    previousIsOpenRef.current = isOpen;

    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;

    if (isOpen && targetSessionId) {
      if (!wasOpen) {
        // Force refresh SSE manager to ensure latest session status is shown
        sseSubscriptionManager.forceRefresh();
        recentToolHydratedSessionsRef.current.delete(targetSessionId);

        // Skip hydration if initialSession already has messages in local desktop mode.
        // Remote chat can restore stale cached snapshots, so always force a fresh hydrate there.
        const hasInitialMessages = (initialSession?.messages?.length ?? 0) > 0;
        const shouldSkipHydration =
          !sessionApiConfig &&
          hasInitialMessages &&
          initialSession?.id === targetSessionId &&
          isConversationHistoryFullyHydrated(initialSession);
        logRecentChatDebug('dialog opened', {
          targetSessionId,
          hasInitialMessages,
          shouldSkipHydration,
          hasInitialSession: Boolean(initialSession),
          initialLoadedMessages: initialSession?.sessionContext?.loadedMessageCount,
          initialTotalMessages: initialSession?.sessionContext?.totalMessages,
          initialHasOlderMessages: initialSession?.sessionContext?.hasOlderMessages,
        });
        if (shouldSkipHydration) {
          hydratedSessionsRef.current.add(targetSessionId);
        } else {
          hydratedSessionsRef.current.delete(targetSessionId);
          logRecentChatDebug('forcing hydrate on open', {
            targetSessionId,
            reason: 'initial session not fully hydrated',
          });
          void hydrateSession(targetSessionId, { force: true });
        }
      } else if (!hydratedSessionsRef.current.has(targetSessionId)) {
        logRecentChatDebug('hydrating while dialog remains open', {
          targetSessionId,
          reason: 'session not marked hydrated',
        });
        void hydrateSession(targetSessionId);
      }
      return;
    }

    if (!isOpen && wasOpen && targetSessionId) {
      hydratedSessionsRef.current.delete(targetSessionId);
      recentToolHydratedSessionsRef.current.delete(targetSessionId);
      delete sharedConversationAdoptionSignatureRef.current[targetSessionId];
      delete hydrationRequestSignatureRef.current[targetSessionId];
    }
  }, [
    hydrateSession,
    initialSession?.id,
    initialSession?.messages?.length,
    isOpen,
    sessionId,
    storeSessionKey,
  ]);

  useEffect(() => {
    if (!isOpen) {
      streamHydrationOpenRef.current = false;
      return;
    }

    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    const targetAgentId = resolvedAgent?.id ?? agentId ?? null;

    if (!targetSessionId || !targetAgentId) {
      return;
    }

    if (streamHydrationOpenRef.current) {
      return;
    }

    streamHydrationOpenRef.current = true;

    // Always force-refresh on open so we can reconcile streams persisted under
    // other agents for the same sessionId (initial snapshots can be stale/partial).
    void hydrateSessionLiveStreams(targetAgentId, targetSessionId, { force: true });
  }, [
    agentId,
    hydrateSessionLiveStreams,
    initialSession?.id,
    initialSession?.liveStreamSnapshots,
    isOpen,
    resolvedAgent?.id,
    sessionId,
    storeSessionKey,
  ]);

  // Note: We do NOT abort streams on unmount or dialog close
  // Sessions should continue running in the background until the user explicitly stops them

  useEffect(() => {
    if (!isOpen || !initialSession) {
      return;
    }
    const normalizedInitialSessionId = normalizeSessionId(initialSession.id);
    if (!normalizedInitialSessionId) {
      return;
    }

    initializeSessionFromConversation(initialSession, { fromServer: true });
    setHistoryPaginationBySession(prev => ({
      ...prev,
      [normalizedInitialSessionId]: deriveHistoryPaginationState(
        initialSession,
        prev[normalizedInitialSessionId] ?? defaultHistoryPaginationState()
      ),
    }));
    setSessionId(normalizedInitialSessionId);
  }, [
    deriveHistoryPaginationState,
    initialSession,
    isOpen,
    initializeSessionFromConversation,
    normalizeSessionId,
  ]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const targetSessionId = initialSession?.id || sessionId;
    if (!targetSessionId || !agentId) {
      return;
    }

    const hasMessages = (currentSession?.messages?.length ?? 0) > 0;
    if (hasMessages && isConversationHistoryFullyHydrated(currentSession)) {
      logRecentChatDebug('using current session without hydrate', {
        targetSessionId,
        source: 'currentSession',
        loadedMessages: currentSession?.sessionContext?.loadedMessageCount,
        totalMessages: currentSession?.sessionContext?.totalMessages,
        hasOlderMessages: currentSession?.sessionContext?.hasOlderMessages,
      });
      hydratedSessionsRef.current.add(targetSessionId);
      return;
    }

    // Check cross-window store first - it may have been pre-populated by the main window
    // This avoids duplicate API calls when opening sessions from recent conversations
    const sharedConversation = useSessionConversationStore
      .getState()
      .getConversation(targetSessionId);
    if (sharedConversation && (sharedConversation.messages?.length ?? 0) > 0) {
      const sharedConversationSignature =
        getConversationHistoryHydrationSignature(sharedConversation);
      const previousAdoptedSignature =
        sharedConversationAdoptionSignatureRef.current[targetSessionId] ?? null;
      const shouldAdoptSharedConversation =
        previousAdoptedSignature !== sharedConversationSignature;

      if (shouldAdoptSharedConversation) {
        logRecentChatDebug('adopting shared conversation snapshot', {
          targetSessionId,
          loadedMessages: sharedConversation.sessionContext?.loadedMessageCount,
          totalMessages: sharedConversation.sessionContext?.totalMessages,
          hasOlderMessages: sharedConversation.sessionContext?.hasOlderMessages,
          loadedToolExecutions: sharedConversation.sessionContext?.loadedToolExecutionCount,
          totalToolExecutions: sharedConversation.sessionContext?.totalToolCalls,
          hasOlderToolExecutions: sharedConversation.sessionContext?.hasOlderToolExecutions,
        });
        initializeSessionFromConversation(sharedConversation, { fromServer: true });
        setHistoryPaginationBySession(prev => ({
          ...prev,
          [targetSessionId]: deriveHistoryPaginationState(
            sharedConversation,
            prev[targetSessionId] ?? defaultHistoryPaginationState()
          ),
        }));
        sharedConversationAdoptionSignatureRef.current[targetSessionId] =
          sharedConversationSignature;
      } else {
        logRecentChatDebug('shared snapshot unchanged; skipping re-adopt', {
          targetSessionId,
          signature: sharedConversationSignature,
        });
      }

      if (isConversationHistoryFullyHydrated(sharedConversation)) {
        logRecentChatDebug('shared conversation is already fully hydrated', {
          targetSessionId,
        });
        hydratedSessionsRef.current.add(targetSessionId);
        hydrationRequestSignatureRef.current[targetSessionId] = '';
        return;
      }

      if (hydrationRequestSignatureRef.current[targetSessionId] === sharedConversationSignature) {
        logRecentChatDebug('skipping duplicate hydrate request for shared snapshot', {
          targetSessionId,
          signature: sharedConversationSignature,
        });
        return;
      }
      hydrationRequestSignatureRef.current[targetSessionId] = sharedConversationSignature;
    } else {
      sharedConversationAdoptionSignatureRef.current[targetSessionId] = '';
      hydrationRequestSignatureRef.current[targetSessionId] = '';
    }

    logRecentChatDebug('requesting hydrate from backend', {
      targetSessionId,
      hasCurrentMessages: hasMessages,
      hasSharedConversation: Boolean(sharedConversation),
    });
    void hydrateSession(targetSessionId);
  }, [
    agentId,
    currentSession?.messages?.length,
    currentSession?.toolExecutions?.length,
    hydrateSession,
    deriveHistoryPaginationState,
    initializeSessionFromConversation,
    initialSession?.id,
    isOpen,
    sessionId,
  ]);

  const resetAndClose = useCallback(() => {
    setMessage('');
    setErrorBanner(null);
    setProviderQuotaDialog(null);
    onClose();
  }, [onClose]);

  const handleApproveTool = useCallback(
    async (
      toolExecutionId: string,
      options?: {
        silent?: boolean;
        skipBiometric?: boolean;
        pendingApproval?: SessionPausedAction;
        manualActionId?: string;
      }
    ) => {
      // Use provided pendingApproval or fall back to state
      const approval = options?.pendingApproval ?? pendingToolApproval;
      if (!approval) return;
      const silent = options?.silent ?? false;
      try {
        // macOS approvals are now enforced server-side in p1_system action=approve so
        // voice fallback and direct tool approvals use one consistent auth gate.
        const shouldPromptClientBiometric =
          biometricToolApprovalEnabled &&
          shouldRequireTouchId() &&
          isWindowsPlatform() &&
          !options?.skipBiometric;
        if (shouldPromptClientBiometric) {
          const lastAuthAt = lastToolApprovalAuthAtRef.current ?? 0;
          if (Date.now() - lastAuthAt > TOOL_APPROVAL_TOUCH_ID_TTL_MS) {
            const result = await requireTouchId('Approve tool execution');
            if (!result.success) {
              const errorText = (result.error ?? '').toLowerCase();
              const unavailableOnWindows =
                !result.supported ||
                errorText.includes('not available') ||
                errorText.includes('not supported') ||
                errorText.includes('setup failed');
              if (unavailableOnWindows) {
                console.warn(
                  '[ChatDialogController] Windows Hello unavailable; continuing tool approval without biometric challenge',
                  { error: result.error }
                );
              } else {
                if (!silent) {
                  showError('Biometric approval was cancelled. Please try again.');
                }
                return;
              }
            } else {
              lastToolApprovalAuthAtRef.current = Date.now();
            }
          }
        }
        setApprovingToolId(toolExecutionId);
        setPendingToolApproval(prev => {
          const next =
            prev && prev.id === toolExecutionId ? { ...prev, status: 'approved' as const } : prev;
          return next;
        });
        // Include tool info in body as fallback for cases where pending approval
        // entry is not found (e.g., after app restart or race condition)
        const approveResult = await executeTool({
          toolName: 'p1_system',
          args: {
            action: 'approve',
            toolExecutionId,
            tool: approval.tool,
            targetSessionId: approval.sessionId ?? currentSession?.id,
            ...(options?.manualActionId ? { manualActionId: options.manualActionId } : {}),
          },
          agentId,
          x_aglit_ai_tool_reason: 'UI: Approve pending tool',
        });
        if (!approveResult.success || approveResult.isError) {
          throw new Error(approveResult.error || 'Tool approval request failed');
        }
        // Clear pending approval immediately after API success.
        // The tool executes in the background and results will appear in the session.
        // Let tool/message start events drive loading state to avoid stuck "Loading..."
        sessionEndedRef.current = false;
        setApprovingToolId(null);
        setRejectingToolId(null);
        setPendingToolApproval(prev => (prev && prev.id === toolExecutionId ? null : prev));
        rememberResolvedApproval(toolExecutionId);
        if (approval.sessionId) {
          clearPausedAction(approval.sessionId);
        } else if (currentSession?.id) {
          clearPausedAction(currentSession.id);
        } else if (storeSessionKey) {
          clearPausedAction(storeSessionKey);
        }

        if (!silent) {
          info('Tool approved. Executing…');
        }
      } catch (error) {
        console.error('❌ Failed to approve tool', error);
        if (!silent) {
          showError('Unable to approve tool. Please try again.');
        }
        setPendingToolApproval(prev => {
          const next =
            prev && prev.id === toolExecutionId ? { ...prev, status: 'pending' as const } : prev;
          return next;
        });
        setApprovingToolId(null);
        setRejectingToolId(null);
        if (approvalTimeoutRef.current) {
          clearTimeout(approvalTimeoutRef.current);
          approvalTimeoutRef.current = null;
        }
      }
    },
    [
      agentId,
      biometricToolApprovalEnabled,
      clearPausedAction,
      currentSession?.id,
      info,
      pendingToolApproval,
      rememberResolvedApproval,
      showError,
      storeSessionKey,
    ]
  );

  // Keep ref updated for use in processStreamEvent (avoids adding to its dependencies)
  handleApproveToolRef.current = handleApproveTool;

  const handleRejectTool = useCallback(
    async (
      toolExecutionId: string,
      reason?: string,
      pendingApprovalOverride?: SessionPausedAction,
      manualActionIdOverride?: string
    ) => {
      // Use override if provided (e.g., from sticky approval after controller state was cleared)
      const approval = pendingApprovalOverride ?? pendingToolApproval;
      if (!approval) return false;

      if (approval.type === 'manual') {
        const targetActionId =
          manualActionIdOverride ||
          approval.manualActions?.[1]?.id ||
          approval.manualActions?.[0]?.id ||
          undefined;
        await handleApproveTool(toolExecutionId, {
          pendingApproval: approval,
          manualActionId: targetActionId,
          silent: true,
          skipBiometric: !biometricToolApprovalEnabled,
        });
        setRejectingToolId(null);
        return true;
      }
      setRejectingToolId(toolExecutionId);
      try {
        const rejectResult = await executeTool({
          toolName: 'p1_system',
          args: {
            action: 'reject',
            toolExecutionId,
            reason: reason?.trim() || undefined,
            // Include tool info as fallback for cases where pending approval
            // entry is not found (e.g., after app restart)
            tool: approval.tool,
            targetSessionId: approval.sessionId ?? currentSession?.id,
          },
          agentId,
          x_aglit_ai_tool_reason: 'UI: Reject pending tool',
        });
        if (!rejectResult.success || rejectResult.isError) {
          throw new Error(rejectResult.error || 'Tool rejection request failed');
        }
        setPendingToolApproval(null);
        rememberResolvedApproval(toolExecutionId);
        if (approval.sessionId) {
          clearPausedAction(approval.sessionId);
        } else if (currentSession?.id) {
          clearPausedAction(currentSession.id);
        } else if (storeSessionKey) {
          clearPausedAction(storeSessionKey);
        }
        info('Request canceled. You can continue with a follow-up message.');
        setRejectingToolId(null);
        return true;
      } catch (error) {
        console.error('❌ Failed to reject tool', error);
        showError('Unable to reject tool. Please try again.');
        setRejectingToolId(null);
        return false;
      }
    },
    [
      agentId,
      biometricToolApprovalEnabled,
      clearPausedAction,
      currentSession?.id,
      info,
      handleApproveTool,
      pendingToolApproval,
      pruneToolStreams,
      rememberResolvedApproval,
      showError,
      storeSessionKey,
    ]
  );

  const acknowledgeApprovalResolution = useCallback(
    (toolExecutionId?: string | null, options?: { sessionId?: string | null }) => {
      const resolvedId =
        typeof toolExecutionId === 'string' && toolExecutionId.trim().length > 0
          ? toolExecutionId.trim()
          : null;
      if (resolvedId) {
        rememberResolvedApproval(resolvedId);
      }

      const candidateSessionIds = [
        options?.sessionId ?? null,
        pendingToolApproval?.sessionId ?? null,
        currentSession?.id ?? null,
        storeSessionKey ?? null,
        sessionId ?? null,
      ];
      const seenSessionIds = new Set<string>();
      for (const candidate of candidateSessionIds) {
        if (!candidate) {
          continue;
        }
        const normalized = candidate.trim();
        if (!normalized || seenSessionIds.has(normalized)) {
          continue;
        }
        seenSessionIds.add(normalized);
        clearPausedAction(normalized);
      }

      setApprovingToolId(null);
      setRejectingToolId(null);
      setPendingToolApproval(prev => {
        if (!prev) {
          return prev;
        }
        if (!resolvedId || prev.id === resolvedId) {
          return null;
        }
        return prev;
      });
    },
    [
      clearPausedAction,
      currentSession?.id,
      pendingToolApproval?.sessionId,
      rememberResolvedApproval,
      sessionId,
      storeSessionKey,
    ]
  );

  const processStreamEvent = useCallback(
    (event: StreamEvent, context: { sessionId: string; markAsActive?: boolean }) => {
      const trackedSessionId = context.sessionId;
      if (!trackedSessionId) {
        return;
      }
      const normalizedEventType = event.type === 'tool_started' ? 'tool_start' : event.type;

      recordServerTiming(event, trackedSessionId);

      // Forward relevant events to avatar overlay if active
      forwardEventToAvatarOverlay(trackedSessionId, normalizedEventType, event);

      if (event.type === 'follow_up_received') {
        const now = performance.now();
        followUpReceivedAtRef.current[trackedSessionId] = now;
        const queuedAt = (event as { queuedAt?: number }).queuedAt;
        if (queuedAt) {
          console.log(
            `⏱️ [FE:TIMING] Follow-up queued -> server received: ${Math.round(
              Date.now() - queuedAt
            )}ms`
          );
        }
        return;
      }

      if (
        normalizedEventType === 'tool_start' ||
        event.type === 'message_start' ||
        event.type === 'text_delta'
      ) {
        if (awaitingUserMessageRef.current[trackedSessionId]) {
          awaitingUserMessageRef.current[trackedSessionId] = false;
          const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
          if (trackedSessionId === activeSessionId) {
            updateAwaitingUserMessageState(trackedSessionId);
          }
        }
        const queuedAt = queuedMessageStartRef.current[trackedSessionId];
        if (queuedAt) {
          console.log(
            `⏱️ [FE:TIMING] Queued message -> first activity: ${Math.round(
              performance.now() - queuedAt
            )}ms`
          );
          delete queuedMessageStartRef.current[trackedSessionId];
        }
        const followUpAt = followUpReceivedAtRef.current[trackedSessionId];
        if (followUpAt) {
          console.log(
            `⏱️ [FE:TIMING] Follow-up received -> first activity: ${Math.round(
              performance.now() - followUpAt
            )}ms`
          );
          delete followUpReceivedAtRef.current[trackedSessionId];
        }
        if (event.type === 'message_start' || event.type === 'text_delta') {
          sessionEndedRef.current = false;
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: true,
            hasPendingApproval: false,
          });
        }
      }

      if (event.type === 'session_title_updated') {
        const newTitle = (event as Record<string, any>)?.title;
        if (typeof newTitle === 'string' && newTitle.trim().length > 0) {
          setCurrentSession(prev => {
            if (!prev || prev.id !== trackedSessionId) return prev;
            return { ...prev, title: newTitle.trim() };
          });
        }
        return;
      }

      if (event.type === 'queued_messages_updated' || event.type === 'todos_updated') {
        const payload = (event as Record<string, any>)?.data ?? {};
        const items = Array.isArray(payload?.items)
          ? (payload.items as SessionTodoItem[])
          : Array.isArray(payload?.todos)
            ? (payload.todos as SessionTodoItem[])
            : undefined;
        let nextPendingCount: number | null = null;
        if (items) {
          setQueuedMessages(items);
        }
        const pendingCount = deriveQueuedTodoPendingCount({
          items: items ?? null,
          pendingCount: payload?.pendingCount ?? null,
          summary: payload?.summary ?? null,
        });
        if (typeof pendingCount === 'number') {
          nextPendingCount = pendingCount;
          setQueuedPendingCount(nextPendingCount);
        } else if (items) {
          nextPendingCount = items.filter(item => isTodoPendingLikeStatus(item.status)).length;
          setQueuedPendingCount(nextPendingCount);
        }

        if (items) {
          const cacheKey = `${agentId ?? 'unknown'}:${trackedSessionId}`;
          queuedTodoRefreshCache.set(cacheKey, {
            items,
            pendingCount:
              typeof nextPendingCount === 'number'
                ? nextPendingCount
                : items.filter(item => isTodoPendingLikeStatus(item.status)).length,
            fetchedAt: Date.now(),
          });
        } else {
          const cacheKey = `${agentId ?? 'unknown'}:${trackedSessionId}`;
          const cached = queuedTodoRefreshCache.get(cacheKey);
          if (cached && typeof nextPendingCount === 'number') {
            queuedTodoRefreshCache.set(cacheKey, {
              ...cached,
              pendingCount: nextPendingCount,
              fetchedAt: Date.now(),
            });
          }
        }
        return;
      }

      // Handle message stream end - model finished generating
      if (event.type === 'message_stream_end') {
        if (ENABLE_SESSION_DEBUG_LOGS) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(
              '✅ [ChatDialogController] Message stream ended - awaiting completion event'
            );
          }
        }
        const pendingApprovals = (event as { pendingApprovals?: unknown }).pendingApprovals;
        if (Array.isArray(pendingApprovals) && pendingApprovals.length > 0) {
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setLoading(false);
        }
        // Note: Don't set loading=false here - the session may still have pending tool executions.
        // The session_stop event will properly mark the session as complete.
        return;
      }

      if (
        event.type === 'provider_error' ||
        event.type === 'provider_quota_exceeded' ||
        event.type === 'providerError'
      ) {
        const clearProviderErrorStreamingState = () => {
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setStreamingOutput('');
          streamingOutputRef.current = '';
          syntheticFillerTextRef.current = null;
          streamingBufferRef.current = '';
          if (streamingThrottleRef.current) {
            clearTimeout(streamingThrottleRef.current);
            streamingThrottleRef.current = null;
          }
          markSessionActive(trackedSessionId, {
            isStreaming: false,
            hasPendingApproval: false,
            lastActivity: Date.now(),
          });
        };
        const eventRecord = event as Record<string, unknown>;
        const providerNameRaw = eventRecord.provider;
        const normalizedProvider =
          normalizeProviderInput(
            typeof providerNameRaw === 'string' ? providerNameRaw : undefined
          ) ??
          normalizeProviderInput(currentSession?.sessionContext?.providerSettings?.chatProvider) ??
          normalizeProviderInput(resolvedAgent?.providerSettings?.chatProvider) ??
          null;
        const providerDisplay =
          normalizedProvider !== null ? providerDisplayLabel(normalizedProvider) : null;
        const providerLabel =
          providerDisplay ??
          (typeof providerNameRaw === 'string' && providerNameRaw.trim().length > 0
            ? providerNameRaw.trim()
            : 'Provider');
        const messageTextRaw = eventRecord.message;
        const detailText = extractProviderEventDetailText(eventRecord.details);
        const statusValue =
          (eventRecord as { status?: unknown }).status ??
          (eventRecord as { statusCode?: unknown }).statusCode ??
          (eventRecord as { httpStatus?: unknown }).httpStatus ??
          (eventRecord.details as { status?: unknown } | null)?.status ??
          (eventRecord.details as { statusCode?: unknown } | null)?.statusCode ??
          (eventRecord.details as { httpStatus?: unknown } | null)?.httpStatus ??
          (eventRecord.details as { code?: unknown } | null)?.code ??
          (eventRecord.details as { errorCode?: unknown } | null)?.errorCode ??
          null;
        const isAuthRequired =
          hasAuthStatus(statusValue) ||
          (typeof messageTextRaw === 'string' && isAuthErrorMessage(messageTextRaw)) ||
          (typeof detailText === 'string' && isAuthErrorMessage(detailText));
        const hasQuotaHint =
          (typeof messageTextRaw === 'string' && isQuotaErrorMessage(messageTextRaw)) ||
          (typeof detailText === 'string' && isQuotaErrorMessage(detailText));
        const isQuotaExceeded = event.type === 'provider_quota_exceeded' || hasQuotaHint;
        const isTransientCapacity =
          (typeof messageTextRaw === 'string' && isTransientCapacityMessage(messageTextRaw)) ||
          (typeof detailText === 'string' && isTransientCapacityMessage(detailText));
        const rawMessage =
          typeof messageTextRaw === 'string' && messageTextRaw.trim().length > 0
            ? messageTextRaw.trim()
            : null;
        const quotaTextForHeuristics = `${rawMessage ?? ''}\n${detailText ?? ''}`.trim();
        const quotaTextLower = quotaTextForHeuristics.toLowerCase();
        // Distinguish "hard quota" (upgrade/swap) from transient capacity/rate-limit issues.
        // Some providers send provider_quota_exceeded for both, so we key off message content.
        const shouldTreatQuotaAsCapacity =
          isTransientCapacity ||
          (!isHardQuotaMessage(quotaTextForHeuristics) &&
            (quotaTextLower.includes('rate limit') ||
              quotaTextLower.includes('too many requests') ||
              quotaTextLower.includes('http 429') ||
              quotaTextLower.includes('status 429') ||
              quotaTextLower.includes(' 429') ||
              quotaTextLower.includes('resource exhausted')));
        const shouldKeepSessionOpenOnProviderError = isQuotaExceeded && shouldTreatQuotaAsCapacity;
        const resolveModelLabel = (value: unknown): string | null => {
          if (typeof value !== 'string') {
            return null;
          }
          const trimmed = value.trim();
          return trimmed.length > 0 ? trimmed : null;
        };
        const modelLabel =
          resolveModelLabel(eventRecord.model) ??
          resolveModelLabel(currentSession?.sessionContext?.providerSettings?.chatModel) ??
          resolveModelLabel(resolvedAgent?.providerSettings?.chatModel);
        const errorSignature = [
          event.type,
          providerLabel,
          rawMessage ?? '',
          detailText ?? '',
          modelLabel ?? '',
        ].join('|');
        const lastErrorSignature = lastProviderErrorSignatureRef.current[trackedSessionId];
        if (lastErrorSignature === errorSignature) {
          if (providerQuotaDialog?.sessionId === trackedSessionId) {
            if (isQuotaExceeded && providerQuotaDialog.kind === 'quota') {
              setProviderQuotaDialogOpen(true);
            }
            if (isAuthRequired && providerQuotaDialog.kind === 'account') {
              setProviderQuotaDialogOpen(true);
            }
          }
          clearProviderErrorStreamingState();
          setLoading(false);
          sessionEndedRef.current = !shouldKeepSessionOpenOnProviderError;
          return;
        }
        lastProviderErrorSignatureRef.current[trackedSessionId] = errorSignature;

        if (isQuotaExceeded && shouldTreatQuotaAsCapacity) {
          info(
            `${providerLabel} is running into capacity issues right now. ` +
              'Please try again in a bit or switch providers.'
          );
          clearProviderErrorStreamingState();
          setLoading(false);
          sessionEndedRef.current = false;
          return;
        }
        const quotaMessage = `You've used up your limits for ${providerLabel}${
          modelLabel ? ` for model ${modelLabel}` : ''
        }. Upgrade your plan or swap accounts to continue.`;
        const authMessage = `Account verification required for ${providerLabel}. Verify or swap accounts to continue.`;
        const rawMessageWithDetail =
          !isAuthRequired &&
          !isQuotaExceeded &&
          rawMessage &&
          detailText &&
          isGenericProviderFailureMessage(rawMessage)
            ? `${rawMessage}\n\n${detailText}`
            : rawMessage;
        const shouldOverrideMessage = Boolean(
          isQuotaExceeded && rawMessage && rawMessage !== quotaMessage
        );
        const fallbackMessage = isAuthRequired
          ? authMessage
          : rawMessageWithDetail && !isQuotaExceeded
            ? rawMessageWithDetail
            : isQuotaExceeded
              ? quotaMessage
              : detailText
                ? `${providerLabel} encountered an error: ${detailText}`
                : `${providerLabel} encountered an error and stopped responding.`;

        const providerMetadata = {
          providerEventType: event.type,
          provider: providerLabel,
        };

        if (isAuthRequired && onProviderAuthRequired) {
          const resolveLatestUserMessage = (): string | null => {
            const events = sessionEventsRef.current[trackedSessionId] ?? [];
            for (let index = events.length - 1; index >= 0; index -= 1) {
              const entry = events[index];
              if (entry.kind !== 'message') {
                continue;
              }
              const candidate = entry.message;
              if (candidate.role !== 'user') {
                continue;
              }
              if (typeof candidate.content !== 'string') {
                continue;
              }
              const trimmed = candidate.content.trim();
              if (trimmed) {
                return trimmed;
              }
            }
            const sessionMessages = currentSession?.messages ?? [];
            for (let index = sessionMessages.length - 1; index >= 0; index -= 1) {
              const candidate = sessionMessages[index];
              if (candidate.role !== 'user' || candidate.hidden === true) {
                continue;
              }
              if (typeof candidate.content !== 'string') {
                continue;
              }
              const trimmed = candidate.content.trim();
              if (trimmed) {
                return trimmed;
              }
            }
            return null;
          };

          onProviderAuthRequired({
            provider: normalizedProvider,
            providerLabel,
            sessionId: trackedSessionId,
            message: fallbackMessage,
            retryMessage: resolveLatestUserMessage(),
          });
        }

        const existingEvents = sessionEventsRef.current[trackedSessionId] ?? [];
        const hasSessionContext = Boolean(sessionContextRef.current[trackedSessionId]);
        let updatedExisting = false;
        if (hasSessionContext) {
          for (let index = existingEvents.length - 1; index >= 0; index -= 1) {
            const entry = existingEvents[index];
            if (entry.kind !== 'message') {
              continue;
            }
            const candidate = entry.message;
            if (candidate.role !== 'assistant') {
              continue;
            }
            if (typeof candidate.content !== 'string') {
              continue;
            }
            const candidateContent = candidate.content.trim();
            if (
              candidateContent !== fallbackMessage &&
              (!shouldOverrideMessage || candidateContent !== rawMessage)
            ) {
              continue;
            }
            const nextMessage: SessionMessage = {
              ...candidate,
              content:
                shouldOverrideMessage && candidateContent === rawMessage
                  ? quotaMessage
                  : candidate.content,
              messageType: 'message',
              metadata: {
                ...(candidate.metadata as Record<string, unknown> | undefined),
                ...providerMetadata,
              },
            };
            const nextEvents = [...existingEvents];
            nextEvents[index] = {
              ...entry,
              message: nextMessage,
            };
            sessionEventsRef.current[trackedSessionId] = nextEvents;
            rebuildConversationFromEvents(trackedSessionId);
            updatedExisting = true;
            break;
          }
        }

        if (!updatedExisting) {
          const providerEventMessage: SessionMessage = {
            id: crypto.randomUUID(),
            role: 'assistant',
            content: fallbackMessage,
            timestamp: new Date(),
            messageType: 'message',
            metadata: providerMetadata,
          };
          if (hasSessionContext) {
            const messageEvent: SessionEvent = {
              kind: 'message' as const,
              timestamp: providerEventMessage.timestamp,
              message: providerEventMessage,
            };
            sessionEventsRef.current[trackedSessionId] = insertSessionEventByTimestamp(
              existingEvents,
              messageEvent
            );
            rebuildConversationFromEvents(trackedSessionId);
          } else {
            setCurrentSession(prev => {
              if (!prev) {
                return prev;
              }
              return {
                ...prev,
                messages: [...prev.messages, providerEventMessage],
                lastActivity: new Date(),
              };
            });
            useSessionConversationStore
              .getState()
              .appendMessage(trackedSessionId, providerEventMessage);
          }
        }

        useSessionConversationStore
          .getState()
          .setLastDialogContent(trackedSessionId, fallbackMessage, {
            kind: 'assistant',
            updatedAt: Date.now(),
          });
        useVoiceSessionStore.getState().setVoiceError(trackedSessionId, fallbackMessage);

        const dialogKind = isAuthRequired ? 'account' : isQuotaExceeded ? 'quota' : null;
        if (dialogKind) {
          setProviderQuotaDialog({
            provider: normalizedProvider,
            providerLabel,
            message: fallbackMessage,
            sessionId: trackedSessionId,
            kind: dialogKind,
          });
          setProviderQuotaDialogOpen(true);
        }

        clearSlowTextFillers();
        clearProviderErrorStreamingState();
        setLoading(false);
        sessionEndedRef.current = !shouldKeepSessionOpenOnProviderError;
        return;
      }

      const isAssistantThoughtMessage = (message: SessionMessage | undefined | null): boolean => {
        if (!message || message.role !== 'assistant') {
          return false;
        }
        if (message.messageType === 'thought') {
          return true;
        }
        const metadata = asRecord(message.metadata);
        const metadataMessageType =
          typeof metadata?.messageType === 'string'
            ? metadata.messageType.trim().toLowerCase()
            : '';
        return metadataMessageType === 'thought' || metadata?.isReasoning === true;
      };

      const hasFinalAssistantMessage = (
        messages: SessionMessage[] | undefined,
        finalText: string
      ): boolean => {
        if (!messages || messages.length === 0) {
          return false;
        }
        return messages.some(message => {
          if (!message || message.role !== 'assistant') {
            return false;
          }
          if (typeof message.content !== 'string' || message.content.trim() !== finalText) {
            return false;
          }
          return !isAssistantThoughtMessage(message);
        });
      };

      const appendFinalAssistantMessage = (finalText: string, timestampValue?: unknown): void => {
        const trimmedFinal = finalText.trim();
        if (!trimmedFinal) {
          return;
        }
        clearSlowTextFillers();
        const finalTimestamp =
          timestampValue instanceof Date ||
          typeof timestampValue === 'string' ||
          typeof timestampValue === 'number'
            ? ensureDate(timestampValue)
            : new Date();
        const finalAssistantMessage: SessionMessage = {
          role: 'assistant',
          content: trimmedFinal,
          timestamp: finalTimestamp,
          id: crypto.randomUUID(),
          messageType: 'message', // Final answer from respond_to_user tool (not a 'thought')
          metadata: { fromRespondToUserTool: true },
        };

        const existingEvents = sessionEventsRef.current[trackedSessionId] ?? [];
        const alreadyInEvents = existingEvents.some(
          eventEntry =>
            eventEntry.kind === 'message' &&
            hasFinalAssistantMessage([eventEntry.message], trimmedFinal)
        );
        const alreadyInSession = hasFinalAssistantMessage(currentSession?.messages, trimmedFinal);
        if (alreadyInEvents || alreadyInSession) {
          return;
        }

        const messageEvent: SessionEvent = {
          kind: 'message' as const,
          timestamp: finalTimestamp,
          message: finalAssistantMessage,
        };
        sessionEventsRef.current[trackedSessionId] = insertSessionEventByTimestamp(
          existingEvents,
          messageEvent
        );
        if (sessionContextRef.current[trackedSessionId]) {
          rebuildConversationFromEvents(trackedSessionId);
          return;
        }

        setCurrentSession(prev => {
          if (!prev) return prev;
          return {
            ...prev,
            messages: insertMessageByTimestamp(prev.messages ?? [], finalAssistantMessage),
            lastActivity: new Date(),
          };
        });
      };

      // Handle session_finalized event - this is when the agent properly calls respond_to_user
      if (event.type === 'session_finalized') {
        const finalMessage = (event as any)?.finalMessage;
        const followUpSuggestions = (event as any)?.followUpSuggestions as string[] | undefined;
        const bugReports = sanitizeBugReportPayload((event as any)?.bugs);
        const hiddenFromConversation = (event as any)?.hiddenFromConversation === true;
        const hasFinalMessage =
          typeof finalMessage === 'string' &&
          finalMessage.trim().length > 0 &&
          !hiddenFromConversation;
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '✅ [ChatDialogController] session_finalized:',
            {
              sessionId: trackedSessionId,
              hasFinalMessage,
              followUpCount: Array.isArray(followUpSuggestions) ? followUpSuggestions.length : 0,
              hiddenFromConversation,
            },
          ]);
        }

        // Add the final message as an assistant message and store follow-up suggestions
        if (hasFinalMessage) {
          appendFinalAssistantMessage(finalMessage.trim(), (event as any)?.timestamp ?? Date.now());
        }
        const normalizedSuggestions = Array.isArray(followUpSuggestions)
          ? followUpSuggestions.filter(
              (s): s is string => typeof s === 'string' && s.trim().length > 0
            )
          : [];
        const shouldUpdateSessionMeta =
          hasFinalMessage || normalizedSuggestions.length > 0 || bugReports !== undefined;
        if (shouldUpdateSessionMeta) {
          setCurrentSession(prev => {
            if (!prev) return prev;
            const nextSession: SessionConversation = {
              ...prev,
              lastActivity: new Date(),
            };
            if (hasFinalMessage) {
              nextSession.followUpSuggestions =
                normalizedSuggestions.length > 0 ? normalizedSuggestions : undefined;
            } else if (normalizedSuggestions.length > 0) {
              nextSession.followUpSuggestions = normalizedSuggestions;
            }
            if (bugReports !== undefined) {
              nextSession.bugs = bugReports;
            }
            return nextSession;
          });
        }
        awaitingUserMessageRef.current[trackedSessionId] = true;
        updateLocalSessionContext(trackedSessionId, {
          awaitingUserMessage: true,
          hiddenUntilUserMessage: false,
          prewarmGreeting: null,
          prewarmExamplePhrases: [],
        });
        updateAwaitingUserMessageState(trackedSessionId);
        markSessionActive(trackedSessionId, {
          isStreaming: false,
          lastActivity: Date.now(),
        });
        setSlowTextFillerPending(false);
        setSlowTextFillerText('');
        // respond_to_user finalization should supersede any lingering streaming "thought" text.
        setStreamingOutput('');
        streamingOutputRef.current = '';
        syntheticFillerTextRef.current = null;

        setCurrentSession(prev => {
          if (!prev) {
            return prev;
          }
          const normalizedTools = normalizeConversationToolExecutions({
            toolExecutions: prev.toolExecutions ?? [],
            messages: prev.messages ?? [],
            awaitingUserMessage: true,
            forceComplete: true,
          });
          const toolsChanged =
            normalizedTools.length !== (prev.toolExecutions ?? []).length ||
            normalizedTools.some((tool, index) => tool !== (prev.toolExecutions ?? [])[index]);
          if (!toolsChanged) {
            return prev;
          }
          return {
            ...prev,
            toolExecutions: normalizedTools,
            lastActivity: new Date(),
          };
        });

        const store = useSessionConversationStore.getState();
        const storeConversation = store.conversations[trackedSessionId];
        if (storeConversation) {
          const normalizedStoreTools = normalizeConversationToolExecutions({
            toolExecutions: storeConversation.toolExecutions ?? [],
            messages: storeConversation.messages ?? [],
            awaitingUserMessage: true,
            forceComplete: true,
          });
          const storeToolsChanged =
            normalizedStoreTools.length !== (storeConversation.toolExecutions ?? []).length ||
            normalizedStoreTools.some(
              (tool, index) => tool !== (storeConversation.toolExecutions ?? [])[index]
            );
          if (storeToolsChanged) {
            store.updateConversation(trackedSessionId, {
              ...storeConversation,
              toolExecutions: normalizedStoreTools,
              lastActivity: new Date(),
            });
          }
        }
        // Set loading to false since the current turn is complete, but do NOT mark
        // session as ended. The backend is waiting for a follow-up message and will
        // enter a waiting-for-user state. The session only truly ends
        // on explicit stop, error, or timeout.
        setLoading(false);
        return;
      }

      if (event.type === 'agent_learning_updated') {
        const updatedAgentId =
          typeof (event as any)?.agentId === 'string'
            ? (event as any).agentId
            : resolvedAgent?.id || agentId || null;
        if (updatedAgentId) {
          void fetchSuggestedPhrases(updatedAgentId).then(phrases => {
            if (phrases) {
              setSuggestedPhrases(phrases);
            }
          });
          void useAgentStore.getState().refreshAgents();
        }
        return;
      }

      // Handle stop event
      if (event.type === 'session_stop' || event.type === 'stopped') {
        if (retryBackoffSessionsRef.current.has(trackedSessionId)) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(() => [
              '🔁 [ChatDialogController] Ignoring session_stop during retry backoff',
              { sessionId: trackedSessionId },
            ]);
          }
          sessionEndedRef.current = false;
          markSessionActive(trackedSessionId, {
            isStreaming: false,
            lastActivity: Date.now(),
          });
          setLoading(true);
          return;
        }

        const awaitingUserMessage =
          awaitingUserMessageRef.current[trackedSessionId] === true ||
          hiddenUntilUserMessageRef.current[trackedSessionId] === true;
        const hasUserMessage = Boolean(
          currentSession?.messages?.some(
            message => message.role === 'user' && message.hidden !== true
          )
        );
        if (awaitingUserMessage && !hasUserMessage) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(
              '🛑 [ChatDialogController] Ignoring session_stop for hidden prewarm session'
            );
          }
          setLoading(false);
          return;
        }

        const hasUnresolvedTodos =
          (event as { hasUnresolvedTodos?: boolean })?.hasUnresolvedTodos === true;
        if (hasUnresolvedTodos) {
          sessionEndedRef.current = false;
          awaitingUserMessageRef.current[trackedSessionId] = true;
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog(() => [
              '⏸️ [ChatDialogController] session_stop with unresolved todos; keeping session active',
              {
                sessionId: trackedSessionId,
                unresolvedMessage: (event as any)?.unresolvedMessage ?? null,
              },
            ]);
          }
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setLoading(false);
          void refreshQueuedMessages(trackedSessionId, { force: true });
          return;
        }

        // Check if auto-continue is needed (session ended without finalization)
        const autoContinue = (event as any)?.autoContinue === true;

        const sessionHasPendingApproval = Boolean(
          pendingToolApproval ?? storeActiveSession?.hasPendingApproval
        );
        const shouldHoldForApproval = sessionHasPendingApproval;

        if (shouldHoldForApproval) {
          sessionEndedRef.current = false;
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setLoading(false);
          return;
        }

        if (autoContinue) {
          // Don't set loading=false - we're about to continue
          // Send a continuation message to resume the session
          const continueMessage =
            '[System: Session ended unexpectedly. Please continue from where you left off and complete the task. Remember to call p1_system with action respond_to_user when finished.]';
          // Use setTimeout to allow current event processing to complete
          setTimeout(() => {
            handleStream({
              message: continueMessage,
              suppressUserMessageLog: true,
              recordUserMessage: false,
            });
          }, 100);
          return;
        }

        sessionEndedRef.current = true;
        endedSessionIdRef.current = trackedSessionId;
        setPendingToolApproval(null);
        setApprovingToolId(null);
        setRejectingToolId(null);

        // Always log session_stop for debugging
        if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog('🛑 [ChatDialogController] Session stopped');
        }
        setSlowTextFillerPending(false);
        setSlowTextFillerText('');
        setLoading(false);
        markSessionEnded(trackedSessionId);
        pruneToolStreams(trackedSessionId);

        const liveStreamStoreState = useLiveStreamStore.getState();
        const existingStreams = liveStreamStoreState.streams[trackedSessionId];

        if (existingStreams) {
          Object.values(existingStreams).forEach(entry => {
            if (!entry) {
              return;
            }
            const nextStatus = entry.status === 'error' ? 'error' : 'ended';
            if (entry.status !== nextStatus) {
              // Don't update updatedAt when just changing status - this preserves stream order
              liveStreamStoreState.updateStream(trackedSessionId, {
                ...entry,
                status: nextStatus,
              });
            }
          });
        }

        // Save any partial streaming output as an assistant message before hydration.
        // Use ref-backed latest text to avoid stale closure values inside event handler.
        const latestStreamingOutput = streamingOutputRef.current;
        const shouldPersistStreamingOutputAsThought =
          awaitingUserMessageRef.current[trackedSessionId] !== true;
        if (
          shouldPersistStreamingOutputAsThought &&
          latestStreamingOutput &&
          latestStreamingOutput.trim().length > 0 &&
          !isSyntheticFillerOutput(latestStreamingOutput)
        ) {
          const partialAssistantMessage: SessionMessage = {
            role: 'assistant',
            content: latestStreamingOutput.trim(),
            timestamp: new Date(),
            id: crypto.randomUUID(),
            messageType: 'thought',
          };

          setCurrentSession(prev => {
            if (!prev) return prev;
            return {
              ...prev,
              messages: [...prev.messages, partialAssistantMessage],
              lastActivity: new Date(),
            };
          });
        } else {
          setCurrentSession(prev => (prev ? { ...prev, lastActivity: new Date() } : prev));
        }

        // Clear streaming output after saving it as a message
        setStreamingOutput('');
        streamingOutputRef.current = '';
        syntheticFillerTextRef.current = null;

        // Hydrate session first, then streams after backend finalization completes
        void hydrateSession(trackedSessionId, { force: true }).then(() => {
          const envelopeAgentId =
            typeof (event as any)?.agentId === 'string' && (event as any).agentId.trim().length > 0
              ? (event as any).agentId.trim()
              : null;
          const streamsAgentId = envelopeAgentId ?? resolvedAgent?.id ?? agentId ?? null;
          if (streamsAgentId) {
            void hydrateSessionLiveStreams(streamsAgentId, trackedSessionId, { force: true });
          }
        });

        // Refresh queue state after session stops (queue events may not have been delivered)
        // Skip in windowed mode - main window handles API calls
        if (!windowed) {
          void refreshQueuedMessages(trackedSessionId, { force: true });
        }

        // Backend manages completion status via SSE
        return;
      }

      if (event.type === 'live_stream_event') {
        const envelope = event as unknown as {
          event?: LiveStream | null;
          sessionId?: string | null;
          agentId?: string | null;
        };
        const liveEvent = envelope?.event;
        debugLogToMain('live_stream_event received', {
          hasEvent: !!liveEvent,
          streamId: liveEvent?.streamId,
          appId: liveEvent?.appId,
          frames: liveEvent?.frames?.length ?? 0,
          envelopeSessionId: envelope?.sessionId,
          trackedSessionId,
        });
        if (!liveEvent) {
          return;
        }

        const targetSessionId =
          typeof envelope?.sessionId === 'string' && envelope.sessionId.trim().length > 0
            ? envelope.sessionId.trim()
            : trackedSessionId;
        if (!targetSessionId || targetSessionId !== trackedSessionId) {
          debugLogToMain('live_stream_event: session mismatch, skipping', {
            targetSessionId,
            trackedSessionId,
          });
          return;
        }

        const signature = serializeEvent(event);
        if (signature) {
          const now = Date.now();
          const previous = lastLiveEventSignatureRef.current[targetSessionId];
          if (previous && previous.signature === signature && now - previous.timestamp < 5000) {
            return;
          }
          lastLiveEventSignatureRef.current[targetSessionId] = {
            signature,
            timestamp: now,
          };
        }

        // agentId from envelope, or fall back to current agent context
        const envelopeAgentId =
          typeof envelope?.agentId === 'string' && envelope.agentId.trim().length > 0
            ? envelope.agentId.trim()
            : agentId; // Fall back to current agent context

        debugLogToMain('live_stream_event: ingesting', {
          targetSessionId,
          streamId: liveEvent.streamId,
          agentId: envelopeAgentId,
        });
        useLiveStreamStore.getState().ingestEvent(targetSessionId, liveEvent, envelopeAgentId);

        return;
      }

      if (event.type === 'live_stream_snapshot') {
        const envelope = event as unknown as {
          snapshots?: Record<string, LiveStream> | LiveStream[] | null;
          agentId?: string | null;
        };
        const snapshotPayload = envelope?.snapshots;
        debugLogToMain('live_stream_snapshot received', {
          sessionId: trackedSessionId,
          hasSnapshots: !!snapshotPayload,
          snapshotCount: snapshotPayload
            ? Array.isArray(snapshotPayload)
              ? snapshotPayload.length
              : Object.keys(snapshotPayload).length
            : 0,
          snapshotKeys:
            snapshotPayload && !Array.isArray(snapshotPayload)
              ? Object.keys(snapshotPayload)
              : null,
        });
        if (snapshotPayload) {
          const snapshotAgentId =
            typeof envelope?.agentId === 'string' && envelope.agentId.trim().length > 0
              ? envelope.agentId.trim()
              : (agentId ?? resolvedAgent?.id ?? null);

          const snapshotList = Array.isArray(snapshotPayload)
            ? snapshotPayload
            : Object.values(snapshotPayload);
          debugLogToMain('Processing snapshots', {
            snapshotListLength: snapshotList.length,
            snapshots: snapshotList.map(s => ({
              streamId: s?.streamId,
              appId: s?.appId,
              appName: s?.appName,
              status: s?.status,
            })),
          });
          const normalizedSnapshots = snapshotList
            .map(snapshot =>
              snapshotToLiveStreamEvent(
                snapshot,
                trackedSessionId,
                snapshotAgentId ?? snapshot.agentId ?? agentId ?? resolvedAgent?.id ?? ''
              )
            )
            .filter((entry): entry is LiveStream => Boolean(entry));
          debugLogToMain('Normalized snapshots', {
            normalizedCount: normalizedSnapshots.length,
            normalized: normalizedSnapshots.map(s => ({
              streamId: s.streamId,
              appId: s.appId,
              status: s.status,
            })),
          });
          if (normalizedSnapshots.length > 0) {
            useLiveStreamStore
              .getState()
              .hydrateStreams(trackedSessionId, normalizedSnapshots, snapshotAgentId ?? undefined);
            debugLogToMain('hydrateStreams called', {
              sessionId: trackedSessionId,
              streamCount: normalizedSnapshots.length,
            });
          }
        }
        return;
      }

      // Browser and desktop stream events are handled via live_stream_event envelopes.

      // Always update session active state on tool_start, even when hideToolEvents
      // is true (e.g. remote chat with hideToolUse). This ensures the stop/send button
      // reflects the correct state regardless of whether tool pills are visible.
      if (normalizedEventType === 'tool_start' && event.data && typeof event.data === 'object') {
        const toolData = event.data as ToolStreamPayload & {
          toolName?: string;
          name?: string;
          metadata?: Record<string, unknown>;
          arguments?: Record<string, unknown>;
          displayName?: string;
          result?: unknown;
        };
        const toolArgs = toolData.arguments;
        const toolMeta = toolData.metadata;
        const approvalSignal = resolveToolApprovalSignal(toolData);
        const approvalExecutionId =
          approvalSignal?.toolExecutionId ?? deriveToolExecutionId(trackedSessionId, toolData);
        const toolSource = typeof toolMeta?.source === 'string' ? toolMeta.source : null;
        const toolName = toolData.toolName || toolData.name;
        const toolAction =
          typeof toolArgs?.action === 'string' ? toolArgs.action.trim().toLowerCase() : '';
        const isSystemTool = toolName === SYSTEM_TOOL_NAME;
        const normalizedSystemAction =
          toolAction ||
          (typeof toolMeta?.action === 'string' ? toolMeta.action.trim().toLowerCase() : '');
        const isWaitForMessage = isSystemTool && normalizedSystemAction === 'wait_for_message';
        const isRequestClarification =
          isSystemTool && normalizedSystemAction === 'request_clarification';
        const executeToolsParentExecutionId = resolveExecuteToolsParentExecutionId(
          toolMeta && typeof toolMeta === 'object' ? (toolMeta as Record<string, unknown>) : null
        );
        const hasResolvedExecuteToolsParentApproval = Boolean(
          executeToolsParentExecutionId && wasResolvedApproval(executeToolsParentExecutionId)
        );
        const isUserInitiated = toolArgs?.__userInitiated === true || toolSource === 'user';
        const isPendingApproval =
          !isUserInitiated && approvalSignal
            ? approvalSignal.isPendingApproval && !hasResolvedExecuteToolsParentApproval
            : false;
        const eventTimestamp = parseEventTimestamp(event.timestamp ?? Date.now()).getTime();
        const currentLastActivity =
          currentSession?.lastActivity instanceof Date ? currentSession.lastActivity.getTime() : 0;
        const storeLastActivity =
          typeof storeActiveSession?.lastActivity === 'number'
            ? storeActiveSession.lastActivity
            : 0;
        const latestKnownActivity = Math.max(currentLastActivity, storeLastActivity);
        const isStaleEvent =
          latestKnownActivity > 0 &&
          Number.isFinite(eventTimestamp) &&
          eventTimestamp > 0 &&
          eventTimestamp < latestKnownActivity - 1000;

        const isAwaitingUserMessage = awaitingUserMessageRef.current[trackedSessionId] === true;
        const dialogUpdate = resolveToolDialogUpdate(toolData);
        if (dialogUpdate && !isStaleEvent) {
          updateLastDialogContent(
            trackedSessionId,
            dialogUpdate.text,
            dialogUpdate.kind,
            eventTimestamp
          );
        }

        if (isWaitForMessage || isRequestClarification) {
          if (isStaleEvent) {
            if (ENABLE_SESSION_DEBUG_LOGS) {
              sessionDebugLog(() => [
                '⏭️ [ChatDialogController] Ignoring stale waiting-state tool_start event',
                {
                  sessionId: trackedSessionId,
                  eventTimestamp,
                  latestKnownActivity,
                },
              ]);
            }
          } else {
            awaitingUserMessageRef.current[trackedSessionId] = true;
            const hideConversation = isRequestClarification ? false : true;
            const rawGreeting = isRequestClarification
              ? typeof toolArgs?.details === 'string'
                ? toolArgs.details
                : typeof toolArgs?.summary === 'string'
                  ? toolArgs.summary
                  : null
              : typeof toolArgs?.greetingText === 'string'
                ? toolArgs.greetingText
                : typeof (toolArgs as { introPhrase?: unknown })?.introPhrase === 'string'
                  ? ((toolArgs as { introPhrase?: string }).introPhrase ?? null)
                  : null;
            const greeting =
              typeof rawGreeting === 'string' && rawGreeting.trim().length > 0
                ? rawGreeting.trim()
                : null;
            const rawExamples = Array.isArray(
              (toolArgs as { examplePhrases?: unknown })?.examplePhrases
            )
              ? ((toolArgs as { examplePhrases?: unknown }).examplePhrases as unknown[])
              : [];
            const examplePhrases = isRequestClarification
              ? []
              : rawExamples
                  .map((phrase: unknown) => (typeof phrase === 'string' ? phrase.trim() : ''))
                  .filter((phrase: string) => phrase.length > 0);
            updateLocalSessionContext(trackedSessionId, {
              awaitingUserMessage: true,
              hiddenUntilUserMessage: hideConversation,
              prewarmGreeting: greeting ?? null,
              prewarmExamplePhrases: examplePhrases.length > 0 ? examplePhrases : undefined,
            });
            updateAwaitingUserMessageState(trackedSessionId);
            setLoading(false);
          }
        } else if (isPendingApproval) {
          // Don't show loading while waiting on user approval.
          setLoading(false);
          if (!wasResolvedApproval(approvalExecutionId)) {
            const pendingApproval = buildPendingApprovalFromToolStart({
              executionId: approvalExecutionId,
              toolData: {
                ...toolData,
                metadata: toolMeta,
              },
              eventTimestamp: parseEventTimestamp(event.timestamp ?? Date.now()),
              agentId: resolvedAgent?.id ?? agentId,
              sessionId: trackedSessionId,
            });
            if (sessionEndedRef.current) {
              sessionEndedRef.current = false;
            }
            setPendingToolApproval(prev => {
              if (
                prev &&
                prev.id === pendingApproval.id &&
                prev.status === pendingApproval.status
              ) {
                return prev;
              }
              const previousIsExecuteToolsWrapper = isExecuteToolsPendingApproval(prev);
              const nextIsExecuteToolsWrapper = isExecuteToolsPendingApproval(pendingApproval);
              if (
                previousIsExecuteToolsWrapper &&
                !nextIsExecuteToolsWrapper &&
                prev?.status === 'pending'
              ) {
                return prev;
              }
              return pendingApproval;
            });
            markSessionActive(trackedSessionId, {
              lastActivity: Date.now(),
              isStreaming: false,
              hasPendingApproval: true,
            });
            showToolApprovalNotification(pendingApproval.id, trackedSessionId);
          }
        } else if (!isStaleEvent && !isAwaitingUserMessage) {
          // Any real tool start means the session is active again, even when the tool
          // activity is hidden from the conversation timeline. Otherwise the chat can look
          // stale while background browser/tool work is still progressing.
          sessionEndedRef.current = false;
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: true,
          });
        }
      }

      if (
        (normalizedEventType === 'tool_complete' || normalizedEventType === 'tool_error') &&
        event.data &&
        typeof event.data === 'object'
      ) {
        const toolData = event.data as ToolStreamPayload & {
          toolName?: string;
          name?: string;
          metadata?: Record<string, unknown>;
          arguments?: Record<string, unknown>;
          args?: Record<string, unknown>;
          input?: Record<string, unknown>;
          parameters?: Record<string, unknown>;
          action?: string;
        };
        const executionId = deriveToolExecutionId(trackedSessionId, toolData);
        const approvalSignal = resolveToolApprovalSignal(toolData);
        const approvalExecutionId = approvalSignal?.toolExecutionId ?? executionId;
        const toolArgs =
          toolData.arguments ?? toolData.args ?? toolData.input ?? toolData.parameters ?? undefined;
        const toolMeta = toolData.metadata;
        const toolSource = typeof toolMeta?.source === 'string' ? toolMeta.source : null;
        const toolName = toolData.toolName || toolData.name;
        const toolAction =
          (toolArgs && typeof toolArgs === 'object'
            ? (toolArgs as { action?: string }).action
            : undefined) ??
          toolData.action ??
          (toolMeta && typeof toolMeta === 'object'
            ? (toolMeta as { action?: string }).action
            : undefined);
        const toolActionNormalized =
          typeof toolAction === 'string' ? toolAction.trim().toLowerCase() : '';
        const isSystemTool = toolName === SYSTEM_TOOL_NAME;
        const isTodoTool = toolName === 'p1_todo';
        const normalizedSystemAction =
          toolActionNormalized ||
          (toolMeta &&
          typeof toolMeta === 'object' &&
          typeof (toolMeta as { action?: string }).action === 'string'
            ? ((toolMeta as { action?: string }).action ?? '').trim().toLowerCase()
            : '');
        const hiddenFromConversation =
          toolMeta?.hiddenFromConversation === true || toolMeta?.hidden_from_conversation === true;
        const isUserInitiated =
          (toolArgs && typeof toolArgs === 'object'
            ? (toolArgs as { __userInitiated?: boolean }).__userInitiated === true
            : false) || toolSource === 'user';
        const isWaitForMessage = isSystemTool && normalizedSystemAction === 'wait_for_message';
        const isRequestClarification =
          isSystemTool && normalizedSystemAction === 'request_clarification';
        const isRespondToUser = isSystemTool && normalizedSystemAction === 'respond_to_user';
        const isTodoMutationAction =
          isTodoTool &&
          (toolActionNormalized === 'add' ||
            toolActionNormalized === 'mark_done' ||
            toolActionNormalized === 'complete');
        if (normalizedEventType === 'tool_complete' && isTodoMutationAction) {
          void refreshQueuedMessages(trackedSessionId, { force: true });
        }
        if (isWaitForMessage || isRequestClarification) {
          awaitingUserMessageRef.current[trackedSessionId] = false;
          updateLocalSessionContext(trackedSessionId, {
            awaitingUserMessage: false,
            hiddenUntilUserMessage: false,
            prewarmGreeting: null,
            prewarmExamplePhrases: [],
          });
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: true,
          });
          sessionEndedRef.current = false;
          updateAwaitingUserMessageState(trackedSessionId);
        } else if (isRespondToUser) {
          awaitingUserMessageRef.current[trackedSessionId] = true;
          updateLocalSessionContext(trackedSessionId, {
            awaitingUserMessage: true,
            hiddenUntilUserMessage: false,
            prewarmGreeting: null,
            prewarmExamplePhrases: [],
          });
          updateAwaitingUserMessageState(trackedSessionId);
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: false,
            hasPendingApproval: false,
          });
          setSlowTextFillerPending(false);
          setSlowTextFillerText('');
          setLoading(false);
          // respond_to_user marks turn completion; clear transient stream text immediately.
          setStreamingOutput('');
          streamingOutputRef.current = '';
          syntheticFillerTextRef.current = null;
          if (normalizedEventType === 'tool_complete' && !hiddenFromConversation) {
            const toolFinalMessage =
              toolArgs &&
              typeof toolArgs === 'object' &&
              typeof (toolArgs as { finalMessage?: unknown }).finalMessage === 'string'
                ? (toolArgs as { finalMessage: string }).finalMessage.trim()
                : '';
            if (toolFinalMessage) {
              appendFinalAssistantMessage(
                toolFinalMessage,
                (toolData as { timestamp?: string | number | Date }).timestamp ?? Date.now()
              );
            }

            const toolFollowUpSuggestionsRaw =
              toolArgs && typeof toolArgs === 'object'
                ? (toolArgs as { followUpSuggestions?: unknown }).followUpSuggestions
                : undefined;
            const toolFollowUpSuggestions = Array.isArray(toolFollowUpSuggestionsRaw)
              ? toolFollowUpSuggestionsRaw.filter(
                  (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0
                )
              : [];
            if (toolFollowUpSuggestions.length > 0) {
              setCurrentSession(prev => {
                if (!prev) {
                  return prev;
                }
                return {
                  ...prev,
                  followUpSuggestions: toolFollowUpSuggestions,
                  lastActivity: new Date(),
                };
              });
            }
          }
        }
        const isAwaitingUserMessage = awaitingUserMessageRef.current[trackedSessionId] === true;
        const shouldHoldStop =
          !isUserInitiated &&
          !hiddenFromConversation &&
          !isWaitForMessage &&
          !isRespondToUser &&
          !isAwaitingUserMessage;
        if (shouldHoldStop) {
          activateStopLatch(1500);
        }
        const pausedApprovalId = storeActiveSession?.pausedAction?.id ?? null;
        const shouldResolveApproval =
          approvalExecutionId !== null &&
          (pendingToolApproval?.id === approvalExecutionId ||
            pausedApprovalId === approvalExecutionId ||
            approvalSignal?.hasResolvedApprovalStatus === true);
        if (shouldResolveApproval && approvalExecutionId) {
          rememberResolvedApproval(approvalExecutionId);
          setApprovingToolId(null);
          setRejectingToolId(null);
          setPendingToolApproval(prev => (prev?.id === approvalExecutionId ? null : prev));
          clearPausedAction(trackedSessionId);
          markSessionActive(trackedSessionId, {
            lastActivity: Date.now(),
            isStreaming: false,
            hasPendingApproval: false,
          });
        }
      }

      if (
        hideToolEvents &&
        normalizedEventType === 'tool_start' &&
        event.data &&
        typeof event.data === 'object'
      ) {
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: 'tool_start',
              data: event.data,
            },
          })
        );
      }

      if (!hideToolEvents && normalizedEventType === 'tool_start') {
        if (!event.data || typeof event.data !== 'object') {
          return;
        }

        const toolData = event.data as ToolStreamPayload & {
          id?: string;
          timestamp?: string | number;
          toolName?: string;
          requiresApproval?: boolean;
        };

        const executionId = deriveToolExecutionId(trackedSessionId, toolData);
        if (!toolData.metadata || typeof toolData.metadata !== 'object') {
          toolData.metadata = {};
        }
        const startMetadata = toolData.metadata as Record<string, unknown>;
        startMetadata.isExecuting = true;
        const toolSource = typeof startMetadata.source === 'string' ? startMetadata.source : null;
        const toolArgs = (toolData.arguments as Record<string, any>) ?? {};
        const isUserInitiated = toolArgs.__userInitiated === true || toolSource === 'user';
        const startApprovalStatus =
          typeof startMetadata.approvalStatus === 'string'
            ? startMetadata.approvalStatus.trim().toLowerCase()
            : null;
        const normalizedStartApprovalStatus = normalizeApprovalStatus(startApprovalStatus);
        const requiresApprovalRuntime =
          !isUserInitiated && (startMetadata.requiresApproval as boolean) === true;
        const resolvedToolName = toolData.toolName || toolData.name || 'tool';
        const resolvedDisplayName =
          typeof toolData.displayName === 'string' && toolData.displayName
            ? toolData.displayName
            : typeof startMetadata.displayName === 'string'
              ? (startMetadata.displayName as string)
              : resolvedToolName;
        const eventTimestamp = parseEventTimestamp(event.timestamp ?? Date.now());
        updateToolExecutionRecord(trackedSessionId, executionId, previous => {
          const metadata =
            (toolData.metadata && typeof toolData.metadata === 'object'
              ? (toolData.metadata as Record<string, unknown>)
              : {}) || {};
          const eventExecutionContext =
            toolData.toolExecutionContext && typeof toolData.toolExecutionContext === 'object'
              ? (toolData.toolExecutionContext as Record<string, unknown>)
              : null;
          metadata.isExecuting = true;
          const hiddenFromConversation =
            metadata.hiddenFromConversation === true || metadata.hidden_from_conversation === true;
          const toolNameWithFallback = resolvedToolName || previous?.toolName || 'tool';
          const displayNameWithFallback = previous?.displayName || resolvedDisplayName;
          const priorPresentation = previous?.presentation;
          const resolvedToolId =
            typeof metadata.resolvedToolId === 'string' && metadata.resolvedToolId.trim().length > 0
              ? metadata.resolvedToolId.trim()
              : typeof eventExecutionContext?.resolvedToolId === 'string' &&
                  eventExecutionContext.resolvedToolId.trim().length > 0
                ? eventExecutionContext.resolvedToolId.trim()
                : toolNameWithFallback;
          const nextPresentation = createToolPresentation({
            toolName: toolNameWithFallback,
            resolvedToolId: resolvedToolId || priorPresentation?.resolvedToolId,
            displayName:
              displayNameWithFallback || priorPresentation?.displayName || toolNameWithFallback,
            actionLabel:
              (typeof metadata.actionLabel === 'string' ? metadata.actionLabel : undefined) ??
              priorPresentation?.actionLabel,
            appIcon:
              (typeof metadata.appIcon === 'string' ? metadata.appIcon : undefined) ??
              priorPresentation?.appIcon,
            appId:
              (typeof metadata.appId === 'string' ? metadata.appId : undefined) ??
              priorPresentation?.appId,
          });
          return {
            id: executionId,
            toolName: toolNameWithFallback,
            displayName: nextPresentation.displayName,
            presentation: nextPresentation,
            arguments: (toolData.arguments as Record<string, any>) ?? previous?.arguments ?? {},
            result: previous?.result ?? null,
            isError: previous?.isError ?? false,
            timestamp: eventTimestamp,
            filePath: previous?.filePath ?? '',
            metadata: {
              ...(previous?.metadata ?? {}),
              ...metadata,
            },
            // Set toolExecutionContext.status to 'executing' so UI shows loading indicator
            toolExecutionContext: {
              ...(eventExecutionContext ?? {}),
              ...(previous?.toolExecutionContext ?? {}),
              ...(resolvedToolId ? { resolvedToolId } : {}),
              status: 'executing' as const,
            },
            hiddenFromConversation:
              hiddenFromConversation || previous?.hiddenFromConversation === true,
            requiresApproval: isUserInitiated
              ? false
              : requiresApprovalRuntime || previous?.requiresApproval === true,
            approvalStatus: isUserInitiated
              ? undefined
              : (normalizedStartApprovalStatus ?? previous?.approvalStatus),
          };
        });

        // Dispatch tool_start event for avatar animations
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: 'tool_start',
              data: toolData,
            },
          })
        );
        return;
      }

      // Handle tool completion events (tool_complete or tool_error)
      if (!hideToolEvents && (event.type === 'tool_complete' || event.type === 'tool_error')) {
        if (!event.data || typeof event.data !== 'object') {
          return;
        }
        const phase = event.type === 'tool_error' ? 'error' : 'complete';
        const toolData = event.data as ToolStreamPayload & {
          id?: string;
          result?: unknown;
          error?: string;
        };

        const executionId = deriveToolExecutionId(trackedSessionId, toolData);
        if (!toolData.metadata || typeof toolData.metadata !== 'object') {
          toolData.metadata = {};
        }
        const completionMetadata = toolData.metadata as Record<string, unknown>;
        completionMetadata.isExecuting = false;
        const completionArgs =
          toolData.arguments ?? toolData.args ?? toolData.input ?? toolData.parameters ?? undefined;
        const completionSource =
          typeof completionMetadata.source === 'string' ? completionMetadata.source : null;
        const isUserInitiated =
          (completionArgs && typeof completionArgs === 'object'
            ? (completionArgs as { __userInitiated?: boolean }).__userInitiated === true
            : false) || completionSource === 'user';

        const eventTimestamp = parseEventTimestamp(event.timestamp ?? Date.now());
        const errorText = typeof toolData.error === 'string' ? toolData.error : undefined;

        updateToolExecutionRecord(trackedSessionId, executionId, previous => {
          const baseMetadata =
            (toolData.metadata && typeof toolData.metadata === 'object'
              ? (toolData.metadata as Record<string, unknown>)
              : {}) || {};
          const eventExecutionContext =
            toolData.toolExecutionContext && typeof toolData.toolExecutionContext === 'object'
              ? (toolData.toolExecutionContext as Record<string, unknown>)
              : null;

          const mergedMetadata = {
            ...(previous?.metadata ?? {}),
            ...baseMetadata,
          } as Record<string, unknown>;
          if (errorText) {
            mergedMetadata.errorText = errorText;
            if (/timed out/i.test(errorText)) {
              mergedMetadata.timedOut = true;
            }
          }
          mergedMetadata.isExecuting = false;
          const hiddenFromConversation =
            mergedMetadata.hiddenFromConversation === true ||
            mergedMetadata.hidden_from_conversation === true;

          const reportedResult =
            toolData.result && typeof toolData.result === 'object'
              ? (toolData.result as { isError?: boolean | null })
              : null;
          if (reportedResult?.isError) {
            mergedMetadata.reportedError = true;
          }

          const completionApprovalStatusRaw =
            typeof mergedMetadata.approvalStatus === 'string'
              ? mergedMetadata.approvalStatus
              : null;
          const normalizedCompletionApprovalStatus = normalizeApprovalStatus(
            completionApprovalStatusRaw
          );
          const requiresApprovalRuntime =
            !isUserInitiated && (mergedMetadata.requiresApproval as boolean) === true;

          const fallbackToolName = toolData.toolName || toolData.name || 'tool';
          const fallbackDisplayName: string =
            typeof toolData.displayName === 'string' && toolData.displayName
              ? toolData.displayName
              : fallbackToolName;
          const baseRecordSeed: ToolExecutionRecord =
            previous ??
            ({
              id: executionId,
              toolName: fallbackToolName,
              arguments: (toolData.arguments as Record<string, any>) ?? {},
              result: null,
              isError: false,
              timestamp: eventTimestamp,
              filePath: '',
              metadata: mergedMetadata,
              requiresApproval: requiresApprovalRuntime,
              approvalStatus: normalizedCompletionApprovalStatus,
            } as ToolExecutionRecord);
          const basePresentation = createToolPresentation({
            toolName: baseRecordSeed.toolName || fallbackToolName,
            resolvedToolId:
              (typeof baseRecordSeed.presentation?.resolvedToolId === 'string' &&
              baseRecordSeed.presentation.resolvedToolId.trim().length > 0
                ? baseRecordSeed.presentation.resolvedToolId
                : undefined) ??
              (typeof mergedMetadata.resolvedToolId === 'string'
                ? mergedMetadata.resolvedToolId
                : fallbackToolName),
            displayName:
              (typeof baseRecordSeed.presentation?.displayName === 'string' &&
              baseRecordSeed.presentation.displayName.trim().length > 0
                ? baseRecordSeed.presentation.displayName
                : undefined) ??
              (typeof baseRecordSeed.displayName === 'string' && baseRecordSeed.displayName
                ? baseRecordSeed.displayName
                : fallbackDisplayName),
            actionLabel:
              (typeof baseRecordSeed.presentation?.actionLabel === 'string'
                ? baseRecordSeed.presentation.actionLabel
                : undefined) ??
              (typeof mergedMetadata.actionLabel === 'string'
                ? mergedMetadata.actionLabel
                : undefined),
            appIcon:
              (typeof baseRecordSeed.presentation?.appIcon === 'string'
                ? baseRecordSeed.presentation.appIcon
                : undefined) ??
              (typeof mergedMetadata.appIcon === 'string' ? mergedMetadata.appIcon : undefined),
            appId:
              (typeof baseRecordSeed.presentation?.appId === 'string'
                ? baseRecordSeed.presentation.appId
                : undefined) ??
              (typeof mergedMetadata.appId === 'string' ? mergedMetadata.appId : undefined),
          });
          const baseRecord: ToolExecutionRecord = {
            ...baseRecordSeed,
            presentation: basePresentation,
          };

          const resultText = extractToolOutputText(toolData.result ?? baseRecord.result);
          const nextIsError =
            phase === 'error' ||
            previous?.isError === true ||
            Boolean(errorText) ||
            Boolean(mergedMetadata.timedOut) ||
            Boolean(reportedResult?.isError);

          // Preserve displayName from previous record if available, otherwise use fallback
          const resolvedDisplayName: string =
            typeof toolData.displayName === 'string' && toolData.displayName
              ? toolData.displayName
              : baseRecord.presentation.displayName;
          const resolvedToolId =
            typeof mergedMetadata.resolvedToolId === 'string' &&
            mergedMetadata.resolvedToolId.trim().length > 0
              ? mergedMetadata.resolvedToolId.trim()
              : typeof eventExecutionContext?.resolvedToolId === 'string' &&
                  eventExecutionContext.resolvedToolId.trim().length > 0
                ? eventExecutionContext.resolvedToolId.trim()
                : baseRecord.toolName;
          const nextPresentation = createToolPresentation({
            toolName: toolData.toolName || toolData.name || baseRecord.toolName,
            resolvedToolId: resolvedToolId || baseRecord.presentation.resolvedToolId,
            displayName: resolvedDisplayName || baseRecord.presentation.displayName,
            actionLabel:
              (typeof mergedMetadata.actionLabel === 'string'
                ? mergedMetadata.actionLabel
                : undefined) ?? baseRecord.presentation.actionLabel,
            appIcon:
              (typeof mergedMetadata.appIcon === 'string' ? mergedMetadata.appIcon : undefined) ??
              baseRecord.presentation.appIcon,
            appId:
              (typeof mergedMetadata.appId === 'string' ? mergedMetadata.appId : undefined) ??
              baseRecord.presentation.appId,
          });

          const nextApprovalStatus = resolveCompletionApprovalStatus({
            completionApprovalStatus: normalizedCompletionApprovalStatus,
            previousApprovalStatus: baseRecord.approvalStatus ?? null,
            isError: nextIsError,
          });
          if (nextApprovalStatus) {
            mergedMetadata.approvalStatus = nextApprovalStatus;
          }
          const nextToolStatus =
            nextApprovalStatus === 'pending' && !nextIsError ? ('pending' as const) : undefined;

          return {
            ...baseRecord,
            toolName: toolData.toolName || toolData.name || baseRecord.toolName,
            displayName: nextPresentation.displayName,
            presentation: nextPresentation,
            arguments: (toolData.arguments as Record<string, any>) ?? baseRecord.arguments,
            result: toolData.result ?? baseRecord.result ?? resultText,
            isError: nextIsError,
            timestamp: eventTimestamp,
            metadata: mergedMetadata,
            hiddenFromConversation:
              hiddenFromConversation || baseRecord.hiddenFromConversation === true,
            // Set toolExecutionContext.status to 'completed' or 'error' so UI updates
            toolExecutionContext: {
              ...(eventExecutionContext ?? {}),
              ...(baseRecord.toolExecutionContext ?? {}),
              ...(resolvedToolId ? { resolvedToolId } : {}),
              status: nextToolStatus ?? (nextIsError ? ('error' as const) : ('completed' as const)),
            },
            requiresApproval: isUserInitiated
              ? false
              : baseRecord.requiresApproval || requiresApprovalRuntime,
            approvalStatus: isUserInitiated ? undefined : nextApprovalStatus,
          };
        });

        // Dispatch tool_complete/tool_error event for avatar animations
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: phase === 'error' ? 'tool_error' : 'tool_complete',
              data: toolData,
            },
          })
        );

        // Don't set loading=false here! The session may still be running.
        // Tool completion doesn't mean the session is done - there could be more tools
        // or the agent could still be processing. Only session_stop should end loading.
        return;
      }

      if (
        hideToolEvents &&
        (event.type === 'tool_complete' || event.type === 'tool_error') &&
        event.data &&
        typeof event.data === 'object'
      ) {
        const phase = event.type === 'tool_error' ? 'tool_error' : 'tool_complete';
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: phase,
              data: event.data,
            },
          })
        );
      }

      // Handle clean text deltas from LLM streaming (for chat mode UI rendering)
      // This is separate from raw 'output' events which contain CLI debug output
      // Uses throttling to reduce UI flashing - buffers updates and flushes every 80ms
      if (event.type === 'text_delta') {
        if (
          hiddenUntilUserMessageRef.current[trackedSessionId] &&
          !(sessionEventsRef.current[trackedSessionId] ?? []).some(
            item => item.kind === 'message' && item.message.role === 'user'
          )
        ) {
          return;
        }
        const delta =
          typeof event.delta === 'string'
            ? event.delta.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
            : '';
        if (delta) {
          clearSlowTextFillers();
          // Accumulate in buffer, but guard against streams that send full text snapshots
          const currentBuffer = streamingBufferRef.current;
          if (currentBuffer && delta.startsWith(currentBuffer)) {
            streamingBufferRef.current = delta;
          } else if (currentBuffer && currentBuffer.endsWith(delta)) {
            // Ignore duplicate tail chunks
          } else {
            streamingBufferRef.current += delta;
          }

          // Throttle UI updates to reduce flashing
          if (!streamingThrottleRef.current) {
            streamingThrottleRef.current = setTimeout(() => {
              const bufferedText = streamingBufferRef.current;
              if (bufferedText) {
                if (!isSyntheticFillerOutput(bufferedText)) {
                  syntheticFillerTextRef.current = null;
                }
                setStreamingOutput(bufferedText);
              }
              streamingThrottleRef.current = null;
            }, 80); // Update UI every 80ms for smooth feel
          }
        }
        return;
      }

      if (event.type === 'output' || event.type === 'error_output') {
        // Raw CLI output - skip updating streamingOutput to avoid duplicate/noisy content
        // The text_delta events provide clean text for UI rendering instead
        return;
      }

      if (event.type === 'message_added') {
        const messageSource = event.message ?? event.data;
        if (!messageSource || typeof messageSource !== 'object') return;
        const message = messageSource as {
          role?: string;
          content?: unknown;
          timestamp?: string | number;
          isReasoning?: boolean;
        };
        const rawContent = message.content;
        const rawRole = typeof message.role === 'string' ? message.role.toLowerCase() : 'assistant';
        const normalizedRole: 'assistant' | 'system' | 'user' =
          rawRole === 'user' || rawRole === 'system' ? rawRole : 'assistant';
        let normalizedContent: string;
        if (typeof message.content === 'string') {
          normalizedContent = message.content;
        } else if (message.content != null) {
          try {
            normalizedContent = JSON.stringify(message.content, null, 2);
          } catch {
            normalizedContent = String(message.content);
          }
        } else {
          normalizedContent = '';
        }

        if (Array.isArray(rawContent)) {
          rawContent.forEach(entry => {
            if (!entry || typeof entry !== 'object') {
              return;
            }
            const record = entry as Record<string, unknown>;
            if (record.type === 'tool_result' && typeof record.tool_use_id === 'string') {
              const toolResultContent = (record.content as unknown[]) ?? [];
              const textFragments: string[] = [];
              toolResultContent.forEach(fragment => {
                if (!fragment || typeof fragment !== 'object') {
                  return;
                }
                const piece = fragment as { type?: unknown; text?: unknown };
                if (typeof piece.text === 'string' && piece.text.trim().length > 0) {
                  textFragments.push(piece.text.trim());
                }
              });
              const combinedText = textFragments.join('\n');
              const lowerCombined = combinedText.toLowerCase();
              const isFailure =
                lowerCombined.includes('tool execution failed') ||
                lowerCombined.includes('timed out');
              if (isFailure) {
                updateToolExecutionRecord(trackedSessionId, record.tool_use_id, previous => {
                  const metadata = {
                    ...(previous?.metadata ?? {}),
                    providerErrorText: combinedText,
                  } as Record<string, unknown>;
                  if (lowerCombined.includes('timed out')) {
                    metadata.timedOut = true;
                  }
                  return {
                    ...(previous ?? {
                      id: record.tool_use_id as string,
                      toolName: typeof record.tool_name === 'string' ? record.tool_name : 'tool',
                      arguments: {},
                      result: null,
                      isError: true,
                      timestamp: new Date(),
                      filePath: '',
                      metadata,
                      requiresApproval: false,
                      approvalStatus: undefined,
                    }),
                    metadata,
                    isError: true,
                  } as ToolExecutionRecord;
                });
              }
            }
          });
        }
        if (normalizedRole === 'user') {
          normalizedContent = stripSystemPromptPrefix(normalizedContent);
          // NOTE: We intentionally do NOT call consumePendingClientMessage here.
          // Consuming pending messages before hydration causes a race condition on mobile:
          // 1. Provider stream or session events stream receives user message echo
          // 2. consumePendingClientMessage removes it from pending
          // 3. Hydration replaces sessionEventsRef with server events
          // 4. appendPendingMessages has nothing to add back (already consumed)
          // 5. If server hasn't persisted the message yet → message is LOST
          // The deduplication logic below (alreadyInEvents check) handles duplicates.
          // Let appendPendingMessages consume pending messages during hydration instead.
        }
        if (normalizedRole === 'assistant') {
          if (
            hiddenUntilUserMessageRef.current[trackedSessionId] &&
            !(sessionEventsRef.current[trackedSessionId] ?? []).some(
              item => item.kind === 'message' && item.message.role === 'user'
            )
          ) {
            return;
          }
          clearSlowTextFillers();
          updateStreamingOutput(() => '');
        }

        // Skip empty messages to avoid rendering empty lines in the chat
        // This can happen during race conditions when session ends before content is generated
        if (!normalizedContent.trim()) {
          return;
        }

        // Add message to current conversation via sessionEventsRef to avoid duplicates.
        // Using the ref as source of truth prevents race conditions with React state batching.
        const resolvedTimestamp = ensureDate(message.timestamp ?? Date.now());
        const newMessage: SessionMessage = {
          role: normalizedRole,
          content: normalizedContent,
          timestamp: resolvedTimestamp,
          // Preserve reasoning flag for thought bubble display
          ...(message.isReasoning && {
            messageType: 'thought' as const,
            metadata: { isReasoning: true },
          }),
        };

        // Check sessionEventsRef for duplicates (more reliable than React state)
        const existingEvents = sessionEventsRef.current[trackedSessionId] ?? [];
        const newSignature = buildMessageSignature(newMessage);
        const alreadyInEvents = existingEvents.some(
          event => event.kind === 'message' && buildMessageSignature(event.message) === newSignature
        );

        if (!alreadyInEvents) {
          // Add to events ref and rebuild
          const messageEvent: SessionEvent = {
            kind: 'message' as const,
            timestamp: resolvedTimestamp,
            message: newMessage,
          };
          sessionEventsRef.current[trackedSessionId] = insertSessionEventByTimestamp(
            existingEvents,
            messageEvent
          );
          rebuildConversationFromEvents(trackedSessionId);
        }
      }

      // Handle remote camera request event - dispatch to UI component
      if (event.type === 'remote_camera_request') {
        console.log(
          '[ChatController] 📷 Received remote_camera_request event:',
          event,
          'trackedSessionId:',
          trackedSessionId
        );
        const eventData = (event as Record<string, any>)?.data ?? event;
        if (eventData?.streamId) {
          console.log(
            '[ChatController] 📷 Dispatching remote_camera_request to session:',
            trackedSessionId,
            'data:',
            eventData
          );
          // Dispatch session-specific event for the remote camera component
          window.dispatchEvent(
            new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
              detail: {
                type: 'remote_camera_request',
                data: eventData,
              },
            })
          );
          // Also dispatch global event for components that listen globally
          window.dispatchEvent(
            new CustomEvent('aglit-remote-camera-request', {
              detail: {
                type: 'remote_camera_request',
                data: eventData,
                sessionId: trackedSessionId,
              },
            })
          );
          console.log('[ChatController] 📷 Events dispatched successfully');
        }
      }

      if (event.type === 'remote_desktop_webrtc_request') {
        const eventData = (event as Record<string, any>)?.data ?? event;
        if (eventData?.webrtcSessionId && eventData?.streamId) {
          window.dispatchEvent(
            new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
              detail: {
                type: 'remote_desktop_webrtc_request',
                data: eventData,
              },
            })
          );
          window.dispatchEvent(
            new CustomEvent('aglit-remote-desktop-webrtc-request', {
              detail: {
                type: 'remote_desktop_webrtc_request',
                data: eventData,
                sessionId: trackedSessionId,
              },
            })
          );
        }
      }

      // Handle live stream expand event - dispatch to UI component
      if (event.type === 'live_stream_expand') {
        const eventData = event as Record<string, any>;
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: 'live_stream_expand',
              streamId: eventData.streamId,
              sessionId: trackedSessionId,
            },
          })
        );
      }

      // Handle live stream collapse event - dispatch to UI component
      if (event.type === 'live_stream_collapse') {
        const eventData = event as Record<string, any>;
        window.dispatchEvent(
          new CustomEvent(`aglit-session-event-${trackedSessionId}`, {
            detail: {
              type: 'live_stream_collapse',
              streamId: eventData.streamId || null,
              sessionId: trackedSessionId,
            },
          })
        );
      }
    },
    [
      hideToolEvents,
      streamPreferences.terminal,
      updateLiveStream,
      updateStreamingOutput,
      recordServerTiming,
      hydrateSessionLiveStreams,
      agentId,
      updateToolExecutionRecord,
      updateLastDialogContent,
      hydrateSession,
      resolvedAgent?.id,
      markSessionEnded,
      rebuildConversationFromEvents,
      refreshQueuedMessages,
      pendingToolApproval,
      storeActiveSession?.hasPendingApproval,
      currentSession?.sessionContext?.autoApproveTools,
      autoApproveToolsOverride,
      currentSession?.sessionContext?.providerSettings?.chatProvider,
      currentSession?.id,
      currentSession?.lastActivity,
      sessionId,
      storeActiveSession?.lastActivity,
      updateAwaitingUserMessageState,
      updateLocalSessionContext,
      resolvedAgent?.providerSettings?.chatProvider,
      onProviderAuthRequired,
      windowed,
      showToolApprovalNotification,
    ]
  );

  const processStreamEventRef = useRef(processStreamEvent);
  useEffect(() => {
    processStreamEventRef.current = processStreamEvent;
  }, [processStreamEvent]);

  const queueMessageToSession = useCallback(
    async (
      text: string,
      options: {
        sessionId?: string | null;
        agentId?: string | null;
        clearInput?: boolean;
        toast?: string;
        noSessionMessage?: string;
        toolReason: string;
      }
    ) => {
      const trimmed = text.trim();
      if (!trimmed) {
        return false;
      }

      const activeSessionId =
        options.sessionId ?? sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
      const activeAgentId =
        options.agentId ?? currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
      if (!activeSessionId) {
        console.warn('[ChatDialogController] Queue message aborted: missing session id', {
          toolReason: options.toolReason,
        });
        showError(options.noSessionMessage ?? 'Start the session before queuing a message.');
        return false;
      }

      if (queueSubmittingRef.current[activeSessionId]) {
        console.warn('[ChatDialogController] Queue message skipped: submission in progress', {
          sessionId: activeSessionId,
        });
        return false;
      }

      const now = Date.now();
      const lastQueued = lastQueuedMessageRef.current[activeSessionId];
      if (
        lastQueued &&
        lastQueued.message === trimmed &&
        now - lastQueued.timestamp < QUEUED_MESSAGE_DEDUPE_WINDOW_MS
      ) {
        console.warn('[ChatDialogController] Queue message skipped: recent duplicate', {
          sessionId: activeSessionId,
          text: trimmed,
        });
        return false;
      }

      const storeState = useSessionConversationStore.getState();
      const storeConversation = storeState.getConversation(activeSessionId);
      if (hasRecentQueuedUserMessage(storeConversation, trimmed, now)) {
        console.warn('[ChatDialogController] Queue message skipped: already queued', {
          sessionId: activeSessionId,
          text: trimmed,
        });
        return false;
      }
      const lastMessage =
        storeConversation?.messages?.[storeConversation.messages.length - 1] ?? undefined;
      if (
        lastMessage?.role === 'user' &&
        typeof lastMessage.content === 'string' &&
        lastMessage.content.trim() === trimmed
      ) {
        const lastTimestamp = new Date(lastMessage.timestamp).getTime();
        if (Number.isFinite(lastTimestamp) && now - lastTimestamp < 1500) {
          console.warn('[ChatDialogController] Queue message skipped: last message match', {
            sessionId: activeSessionId,
            text: trimmed,
          });
          return false;
        }
      }

      lastQueuedMessageRef.current[activeSessionId] = {
        message: trimmed,
        timestamp: now,
      };
      queueSubmittingRef.current[activeSessionId] = true;
      hiddenUntilUserMessageRef.current[activeSessionId] = false;
      updateLocalSessionContext(activeSessionId, {
        awaitingUserMessage: false,
        hiddenUntilUserMessage: false,
      });
      const queuedMessage: SessionMessage = {
        role: 'user',
        content: trimmed,
        timestamp: new Date(),
        metadata: {
          source: 'queued_user_message',
        },
        status: 'queued',
      };
      const clientMessageId = ensureClientMessageId(queuedMessage);
      // Ensure the cross-window store has enough context so the optimistic message renders immediately.
      // Without this, appendMessage() may create a minimal conversation that loses to currentSession in
      // ChatDialog's sessionForTimeline selection, causing a visible delay until SSE catches up.
      if (currentSession?.id === activeSessionId) {
        const storeMsgCount = storeConversation?.messages?.length ?? 0;
        const storeToolCount = storeConversation?.toolExecutions?.length ?? 0;
        const localMsgCount = currentSession.messages?.length ?? 0;
        const localToolCount = currentSession.toolExecutions?.length ?? 0;
        if (!storeConversation || storeMsgCount + storeToolCount < localMsgCount + localToolCount) {
          storeState.updateConversation(activeSessionId, currentSession);
        }
        setCurrentSession(prev => {
          if (!prev || prev.id !== activeSessionId) {
            return prev;
          }
          const existing = prev.messages ?? [];
          // Avoid duplicates if this was already injected (e.g., fast double-click).
          if (existing.some(msg => (msg as any).clientMessageId === clientMessageId)) {
            return prev;
          }
          return {
            ...prev,
            messages: [...existing, queuedMessage],
            lastActivity: new Date(),
          };
        });
      }
      storeState.appendMessage(activeSessionId, queuedMessage);
      const voiceSessionState = useVoiceSessionStore.getState().sessions[activeSessionId];
      if (voiceSessionState?.isVoiceMode) {
        const queuedPhraseSource =
          (activeAgentId
            ? useAgentStore.getState().agents.find(candidate => candidate.id === activeAgentId)
            : null) ?? resolvedApiAgent;
        const rawQueuedPhrases = (queuedPhraseSource as { queuedMessagePhrases?: unknown } | null)
          ?.queuedMessagePhrases;
        const configuredQueuedPhrases = Array.isArray(rawQueuedPhrases)
          ? rawQueuedPhrases.filter(
              (phrase: unknown): phrase is string =>
                typeof phrase === 'string' && phrase.trim().length > 0
            )
          : [];
        const phrasePool =
          configuredQueuedPhrases.length > 0
            ? configuredQueuedPhrases
            : DEFAULT_QUEUED_MESSAGE_PHRASES;
        const filler = phrasePool[Math.floor(Math.random() * phrasePool.length)];
        useVoiceSessionStore.getState().triggerQueuedMessageFiller(activeSessionId, filler);
      }
      console.log('[ChatDialogController] Queued message locally', {
        sessionId: activeSessionId,
        clientMessageId,
        text: trimmed,
      });
      pendingClientMessagesRef.current[activeSessionId] = [
        ...(pendingClientMessagesRef.current[activeSessionId] ?? []),
        queuedMessage,
      ];
      queuedMessageStartRef.current[activeSessionId] = performance.now();

      setQueueSubmitting(true);
      try {
        const result = await p1_chatTools.chat(
          {
            action: 'queue_message',
            session_id: activeSessionId,
            message: trimmed,
            ...(activeAgentId ? { agent_id: activeAgentId } : {}),
          } as any,
          options.toolReason
        );
        if (!result.success) {
          throw new Error(result.error || 'Failed to queue message');
        }
        console.log('[ChatDialogController] Queue message delivered to backend', {
          sessionId: activeSessionId,
          clientMessageId,
          toolReason: options.toolReason,
        });
        markSessionActive(activeSessionId, {
          lastActivity: Date.now(),
          isStreaming: true,
        });
        awaitingUserMessageRef.current[activeSessionId] = false;
        updateAwaitingUserMessageState(activeSessionId);
        useSessionConversationStore.getState().markMessageAsSent(activeSessionId, clientMessageId);
        lastQueuedMessageRef.current[activeSessionId] = {
          message: trimmed,
          timestamp: Date.now(),
        };
        if (options.clearInput) {
          setMessage('');
        }
        if (options.toast) {
          info(options.toast);
        }
        return true;
      } catch (error) {
        console.error('❌ [ChatDialog] Failed to queue message:', error);
        showError('Failed to queue message. Please try again.');
        const existingConversation = storeState.getConversation(activeSessionId);
        if (existingConversation?.messages) {
          const filteredMessages = existingConversation.messages.filter(
            msg => msg.clientMessageId !== clientMessageId
          );
          storeState.updateConversation(activeSessionId, {
            ...existingConversation,
            messages: filteredMessages,
          });
        }
        setCurrentSession(prev => {
          if (!prev || prev.id !== activeSessionId) {
            return prev;
          }
          const existing = prev.messages ?? [];
          const filtered = existing.filter(msg => (msg as any).clientMessageId !== clientMessageId);
          if (filtered.length === existing.length) {
            return prev;
          }
          return { ...prev, messages: filtered, lastActivity: new Date() };
        });
        return false;
      } finally {
        queueSubmittingRef.current[activeSessionId] = false;
        setQueueSubmitting(false);
      }
    },
    [
      currentSession,
      info,
      sessionId,
      setMessage,
      resolvedApiAgent,
      setCurrentSession,
      showError,
      markSessionActive,
      updateAwaitingUserMessageState,
      updateLocalSessionContext,
    ]
  );

  const appendQueuedMessageLocally = useCallback((text: string, targetSessionId: string | null) => {
    const trimmed = text.trim();
    if (!trimmed || !targetSessionId) {
      return;
    }

    const now = Date.now();
    const lastQueued = lastQueuedMessageRef.current[targetSessionId];
    if (
      lastQueued &&
      lastQueued.message === trimmed &&
      now - lastQueued.timestamp < QUEUED_MESSAGE_DEDUPE_WINDOW_MS
    ) {
      return;
    }

    const storeState = useSessionConversationStore.getState();
    const conversation = storeState.getConversation(targetSessionId);
    if (hasRecentQueuedUserMessage(conversation, trimmed, now)) {
      return;
    }
    const lastMessage = conversation?.messages?.[conversation.messages.length - 1];
    if (
      lastMessage?.role === 'user' &&
      typeof lastMessage.content === 'string' &&
      lastMessage.content.trim() === trimmed
    ) {
      const lastTimestamp = new Date(lastMessage.timestamp).getTime();
      if (Number.isFinite(lastTimestamp) && now - lastTimestamp < 1500) {
        return;
      }
    }

    const queuedMessage: SessionMessage = {
      role: 'user',
      content: trimmed,
      timestamp: new Date(),
      metadata: {
        source: 'queued_user_message',
      },
      status: 'queued',
    };
    const clientMessageId = ensureClientMessageId(queuedMessage);
    storeState.appendMessage(targetSessionId, queuedMessage);
    pendingClientMessagesRef.current[targetSessionId] = [
      ...(pendingClientMessagesRef.current[targetSessionId] ?? []),
      queuedMessage,
    ];
    queuedMessageStartRef.current[targetSessionId] = performance.now();
    lastQueuedMessageRef.current[targetSessionId] = {
      message: trimmed,
      timestamp: now,
    };
    storeState.markMessageAsSent(targetSessionId, clientMessageId);
  }, []);

  // No reconnection logic needed - SSE events flow automatically
  // Backend broadcasts all events to all connected clients

  const handleStream = useCallback(
    async (payload: {
      message: string;
      suppressUserMessageLog?: boolean;
      recordUserMessage?: boolean;
      attachments?: AttachmentPayload[] | null;
      voiceMode?: boolean;
    }) => {
      // E2E Frontend timing
      const feTimingStart = performance.now();
      console.log(`⏱️ [FE:TIMING] handleStream started at ${new Date().toISOString()}`);

      const {
        message: userMessage,
        suppressUserMessageLog = false,
        recordUserMessage = true,
        attachments,
        voiceMode = false,
      } = payload;
      const trimmed = userMessage.trim();
      if (!trimmed) {
        return;
      }

      if (recordUserMessage !== false) {
        if (providerQuotaDialog) {
          setProviderQuotaDialog(null);
        }
        if (providerQuotaDialogOpen) {
          setProviderQuotaDialogOpen(false);
        }
      }

      const activeSessionId =
        sessionIdRef.current ?? sessionId ?? currentSession?.id ?? initialSession?.id ?? null;
      const awaitingUserMessage = activeSessionId
        ? awaitingUserMessageRef.current[activeSessionId] ||
          hiddenUntilUserMessageRef.current[activeSessionId]
        : false;
      if (awaitingUserMessage) {
        if (attachments && attachments.length > 0) {
          showError('Attachments are not supported while awaiting a prewarmed message.');
          return;
        }
        await queueMessageToSession(trimmed, {
          sessionId: activeSessionId,
          agentId: currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null,
          toolReason: 'UI: Queue message for awaiting prewarm session',
          toast: 'Message queued for the prewarmed session.',
        });
        return;
      }

      const pendingApproval = shouldQueueTextInputForPendingApproval(pendingToolApproval?.status)
        ? pendingToolApproval
        : null;
      if (pendingApproval) {
        if (attachments && attachments.length > 0) {
          showError('Attachments are not supported while a tool approval is pending.');
          return;
        }
        console.log('[ChatDialogController] Queueing follow-up while approval is pending', {
          sessionId: activeSessionId,
          approvalId: pendingApproval.id,
          approvalTool:
            pendingApproval.tool?.presentation?.resolvedToolId ?? pendingApproval.tool?.name,
          messagePreview: trimmed.slice(0, 120),
          voiceMode,
        });
        await queueMessageToSession(trimmed, {
          sessionId: activeSessionId,
          agentId: currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null,
          toolReason: 'UI: Queue follow-up while tool approval pending',
          toast: 'Message queued until the pending approval is resolved.',
          noSessionMessage: 'Start a session before sending another message.',
        });
        return;
      }

      const streamingLastActivity =
        storeActiveSession?.streamingUpdatedAt ?? storeActiveSession?.lastActivity ?? 0;
      const isStreamingStale =
        streamingLastActivity > 0 && Date.now() - streamingLastActivity > 15000;
      const hasStreamingOutput =
        typeof storeActiveSession?.streamingOutput === 'string' &&
        storeActiveSession.streamingOutput.length > 0;
      let isSessionStreaming = Boolean(
        storeActiveSession &&
        (storeActiveSession.status === 'active' ||
          storeActiveSession.isStreaming ||
          storeActiveSession.hasPendingApproval)
      );
      if (
        isSessionStreaming &&
        storeActiveSession?.isStreaming &&
        !storeActiveSession?.hasPendingApproval &&
        isStreamingStale &&
        !streamingOutput &&
        !streamingBufferRef.current &&
        !liveStreamsRunning &&
        !hasStreamingOutput
      ) {
        console.warn('[ChatDialogController] Clearing stale streaming state', {
          sessionId: activeSessionId,
          streamingUpdatedAt: storeActiveSession.streamingUpdatedAt,
          lastActivity: storeActiveSession.lastActivity,
        });
        if (activeSessionId) {
          markSessionActive(activeSessionId, {
            lastActivity: Date.now(),
            isStreaming: false,
          });
        }
        isSessionStreaming = false;
      }
      if (isSessionStreaming) {
        if (attachments && attachments.length > 0) {
          showError('Attachments are not supported while a session is active.');
          return;
        }
        console.log('[ChatDialogController] Queueing follow-up due to active session', {
          sessionId: activeSessionId,
          isStreaming: storeActiveSession?.isStreaming,
          hasPendingApproval: storeActiveSession?.hasPendingApproval,
        });
        await queueMessageToSession(trimmed, {
          sessionId: activeSessionId,
          agentId: currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null,
          toolReason: 'UI: Queue follow-up while session active',
          toast: 'Message queued for the active session.',
          noSessionMessage: 'Start a session before sending another message.',
        });
        return;
      }

      const normalizedSessionProvider = normalizeProviderInput(
        currentSession?.sessionContext?.providerSettings?.chatProvider ?? undefined
      );
      const invocationProvider: Provider = normalizedSessionProvider ?? 'claude';

      // Get vision provider/model from agent config (don't default to chat provider)
      const agentVisionProvider = resolvedApiAgent?.providerSettings?.visionProvider;
      const agentVisionModel = resolvedApiAgent?.providerSettings?.visionModel;

      sessionEndedRef.current = false;

      // Prevent duplicate submissions from rapid clicks (race condition guard)
      if (isSendingRef.current) {
        if (attachments && attachments.length > 0) {
          showError('Please wait for the current response before sending attachments.');
          return;
        }

        const activeSessionId = sessionId || currentSession?.id;
        await queueMessageToSession(trimmed, {
          sessionId: activeSessionId,
          agentId: currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null,
          toolReason: 'UI: Queue follow-up while session active',
          toast: 'Message queued for the next tool response.',
          noSessionMessage: 'Start a session before sending another message.',
        });
        return;
      }
      isSendingRef.current = true;

      const messageWithSystemPrompt = trimmed;

      const shouldRecordUser = recordUserMessage !== false;
      activateStopLatch();
      setLoading(true);
      setSlowTextFillerPending(true);
      setSlowTextFillerText('');
      setErrorBanner(null);
      setLocallyAborted(false); // Reset abort flag when starting new message

      let existingSessionId =
        normalizeSessionId(sessionIdRef.current) ??
        normalizeSessionId(sessionId) ??
        normalizeSessionId(currentSession?.id) ??
        normalizeSessionId(initialSession?.id) ??
        null;

      // Don't reuse ended sessions unless we already have conversation context for them.
      // This prevents accidental new sessions when reopening a known chat after restart.
      if (existingSessionId && endedSessionsMap[existingSessionId]) {
        const existingConversation = useSessionConversationStore
          .getState()
          .getConversation(existingSessionId);
        const hasConversationContext =
          Boolean(existingConversation) ||
          currentSession?.id === existingSessionId ||
          initialSession?.id === existingSessionId;

        if (!hasConversationContext) {
          existingSessionId = null;
        } else if (ENABLE_SESSION_DEBUG_LOGS) {
          sessionDebugLog(() => [
            '[ChatDialogController] Reusing ended session with loaded context',
            { existingSessionId },
          ]);
        }
      }

      if (forkedFromSessionId && existingSessionId === forkedFromSessionId) {
        existingSessionId = null;
      }
      let resolvedSessionId: string | null = existingSessionId;
      let sourceSession = currentSession;

      if (!resolvedSessionId) {
        try {
          // Check if we're in remote chat context (has custom init path builder)
          const isRemoteChat = !!sessionApiConfig?.buildInitSessionPath;

          let init: {
            success?: boolean;
            sessionId?: string;
            provider?: string;
            model?: string | null;
            prewarmed?: boolean;
          };

          const initStart = performance.now();
          if (isRemoteChat) {
            // Remote chat uses chatAPI which includes signing headers
            init = await chatAPI.initSession({
              agentId,
              context: normalizedSessionContext ?? undefined,
              userInitiated: true,
            });
          } else {
            // Standard desktop path - use typed API
            init = await typedApi.post(
              '/agents/{agentId}/sessions/init',
              // Don't pass provider or model - let backend derive from agent/system settings
              normalizedSessionContext
                ? { context: normalizedSessionContext, userInitiated: true }
                : { userInitiated: true },
              { params: { agentId } }
            );
          }
          console.log(
            `⏱️ [FE:TIMING] Session init API: ${(performance.now() - initStart).toFixed(0)}ms`
          );

          if (!(init?.success && typeof init.sessionId === 'string' && init.sessionId.trim())) {
            console.error('❌ [ChatDialog] Session init failed:', init);
            throw new Error('Unable to create session');
          }

          resolvedSessionId = init.sessionId.trim();

          // Use provider/model from init response (backend determines from system/agent settings)
          // Fall back to locally derived values only if init response is missing them
          const sessionProvider =
            (init.provider ? normalizeProviderInput(init.provider) : null) ?? invocationProvider;
          const sessionModel = init.model ?? effectiveModel ?? undefined;

          analyticsService.trackSession('session_start', {
            provider: sessionProvider ?? undefined,
            model: sessionModel ?? undefined,
            agentId,
            sessionId: resolvedSessionId,
          });
          analyticsService.trackEvent('chat_created', {
            agent_id: agentId,
            session_id: resolvedSessionId,
            provider_name: sessionProvider ?? undefined,
            model_name: sessionModel ?? undefined,
            source: isRemoteChat ? 'remote_chat' : 'desktop_chat',
          });

          sourceSession = {
            id: resolvedSessionId,
            agentId,
            agentName: resolvedAgent?.name ?? agentId,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: '',
            messages: [],
            toolExecutions: [],
            sessionContext: {
              providerSettings: {
                chatProvider: sessionProvider,
                chatModel: sessionModel,
                visionProvider: agentVisionProvider,
                visionModel: agentVisionModel,
              },
            },
            pausedAction: null,
          };
          sessionIdRef.current = resolvedSessionId;
          setSessionId(resolvedSessionId);

          // Immediately subscribe to SSE events BEFORE marking active.
          // This ensures the subscription is established before /chats/stream starts sending events,
          // preventing race conditions where events arrive before the subscription is ready.
          if (!sessionEventsManager.isSubscribed(resolvedSessionId)) {
            sessionEventsManager.subscribeToSession(resolvedSessionId, agentId).catch(error => {
              console.warn('[handleStream] Failed to subscribe to new session events', {
                sessionId: resolvedSessionId,
                agentId,
                error,
              });
            });
          }

          // Register prewarmed sessions without forcing streaming.
          // Streaming/loading should only start once we see real message/tool activity.
          markSessionActive(resolvedSessionId, {
            agentId,
            agentName: resolvedAgent?.name ?? agentId,
            title: messageWithSystemPrompt || resolvedAgent?.name || agentId,
            provider: sessionProvider,
            lastActivity: Date.now(),
            isStreaming: false,
            prewarm: init?.prewarmed === true,
          });

          if (!sourceSession) {
            sourceSession = {
              id: resolvedSessionId,
              agentId,
              agentName: resolvedAgent?.name ?? agentId,
              sessionPath: '',
              startTime: new Date(),
              lastActivity: new Date(),
              title: '',
              messages: [],
              toolExecutions: [],
              pausedAction: null,
              sessionContext: {
                providerSettings: {
                  chatProvider: sessionProvider,
                  chatModel: sessionModel,
                  visionProvider: agentVisionProvider,
                  visionModel: agentVisionModel,
                },
              },
            };
          }
          // Mark as hydrated immediately to prevent the useEffect from re-fetching
          // and potentially overwriting our optimistic user message with empty data
          hydratedSessionsRef.current.add(resolvedSessionId);
          if (forkedFromSessionId && forkedFromSessionId !== resolvedSessionId) {
            clearLiveStream(forkedFromSessionId);
          }
          setForkedFromSessionId(null);
          forkHydratedRef.current = false;
        } catch (error) {
          console.error('❌ Failed to initialise session', error);
          setLoading(false);
          isSendingRef.current = false;
          showError(
            error instanceof Error ? error.message : 'Unable to start session. Please try again.'
          );
          return;
        }
      }

      if (!resolvedSessionId) {
        setLoading(false);
        isSendingRef.current = false;
        return;
      }

      promoteSketchAttachmentStreams({
        attachments,
        targetSessionId: resolvedSessionId,
        targetAgentId: agentId,
        sourceSessionId: existingSessionId,
      });

      // Mark session active immediately so "thinking" banner shows in text mode
      // (voice mode does this in ChatDialog's onFinalTranscription callback)
      clearLocalStoppedSession(resolvedSessionId);
      markSessionActive(resolvedSessionId, {
        agentId,
        agentName: resolvedAgent?.name ?? agentId,
        lastActivity: Date.now(),
        isStreaming: true,
        prewarm: false,
      });

      // Clear awaiting-user-message state immediately so the stop button appears.
      // Without this, stopAvailable stays false (requires !awaitingUserMessage) until
      // the next tool/message activity event arrives, leaving a gap where Send shows instead of Stop.
      if (awaitingUserMessageRef.current[resolvedSessionId]) {
        awaitingUserMessageRef.current[resolvedSessionId] = false;
        updateAwaitingUserMessageState(resolvedSessionId);
      }

      const controller = new AbortController(); // For HTTP request cancellation only
      activeStreamControllerRef.current = controller;

      const uiAttachments =
        attachments && attachments.length > 0
          ? attachments.map(attachment => ({
              name: attachment.name,
              mimeType: attachment.mimeType,
              size: attachment.size,
              sessionAssetUri: attachment.sessionAssetUri,
              relativePath: attachment.relativePath,
              localUri: attachment.localUri,
              // Window identity metadata
              ...(attachment.appId ? { appId: attachment.appId } : {}),
              ...(attachment.appName ? { appName: attachment.appName } : {}),
              ...(attachment.windowId ? { windowId: attachment.windowId } : {}),
              ...(attachment.tabId ? { tabId: attachment.tabId } : {}),
              ...(attachment.tabName ? { tabName: attachment.tabName } : {}),
              ...(attachment.windowName ? { windowName: attachment.windowName } : {}),
              ...(attachment.appIcon ? { appIcon: attachment.appIcon } : {}),
            }))
          : null;

      const userMessageRecord: SessionMessage | null = shouldRecordUser
        ? ({
            role: 'user',
            content: trimmed,
            timestamp: new Date(),
            ...(uiAttachments && uiAttachments.length > 0 ? { attachments: uiAttachments } : {}),
          } as SessionMessage)
        : null;
      if (userMessageRecord) {
        ensureClientMessageId(userMessageRecord);
      }

      const baseMessages = sourceSession?.messages ?? [];
      const nextMessages =
        shouldRecordUser && userMessageRecord ? [...baseMessages, userMessageRecord] : baseMessages;

      const fallbackTitle = trimmed.substring(0, 60);
      const hasExistingTitle = Boolean(
        typeof sourceSession?.title === 'string' && sourceSession.title.trim().length > 0
      );
      const baseSession: SessionConversation = sourceSession
        ? {
            ...sourceSession,
            messages: nextMessages,
            lastActivity: new Date(),
            title: shouldRecordUser && !hasExistingTitle ? fallbackTitle : sourceSession.title,
          }
        : {
            id: resolvedSessionId,
            agentId,
            agentName: resolvedAgent?.name ?? agentId,
            sessionPath: '',
            startTime: new Date(),
            lastActivity: new Date(),
            title: shouldRecordUser ? fallbackTitle : fallbackTitle || 'Session',
            messages: nextMessages,
            toolExecutions: [],
            pausedAction: null,
            sessionContext: {
              providerSettings: {
                chatProvider: invocationProvider,
                chatModel: effectiveModel ?? undefined,
                visionProvider: agentVisionProvider,
                visionModel: agentVisionModel,
              },
            },
          };

      if (userMessageRecord) {
        const existingPending = pendingClientMessagesRef.current[resolvedSessionId] ?? [];
        pendingClientMessagesRef.current[resolvedSessionId] = [
          ...existingPending,
          userMessageRecord,
        ];
      }

      if (shouldRecordUser || !currentSession) {
        initializeSessionFromConversation(baseSession);
      }
      updateStreamingOutput(() => '');

      let receivedStreamEvent = false;

      const handleError = (error: unknown) => {
        const domExceptionCtor: typeof DOMException | undefined =
          typeof DOMException !== 'undefined' ? DOMException : undefined;
        const isAbortError =
          (domExceptionCtor && error instanceof domExceptionCtor && error.name === 'AbortError') ||
          (error instanceof Error && error.name === 'AbortError');

        if (isAbortError) {
          if (ENABLE_SESSION_DEBUG_LOGS) {
            sessionDebugLog('ℹ️ [ChatDialogController] Stream cancelled by user');
          }
          updateStreamingOutput(() => '');
          clearStopLatch();
          setErrorBanner(null);
          return;
        }

        console.error('❌ Stream error', error);
        const message =
          error instanceof Error ? error.message : 'Agent reported an error while processing.';
        setErrorBanner(message);
        updateStreamingOutput(() => '');
        clearStopLatch();
      };

      const processEventWrapper = (event: StreamEvent) => {
        // Skip processing events after stream was aborted (user pressed stop)
        if (controller.signal.aborted) {
          return;
        }

        try {
          receivedStreamEvent = true;
          const signature = serializeEvent(event);
          if (signature) {
            const buffer =
              liveProcessedEventBufferRef.current[resolvedSessionId!] ?? new Set<string>();
            buffer.add(signature);
            while (buffer.size > 500) {
              const iterator = buffer.values();
              const first = iterator.next();
              if (first.done || !first.value) {
                break;
              }
              buffer.delete(first.value);
            }
            liveProcessedEventBufferRef.current[resolvedSessionId!] = buffer;
          }
          processStreamEvent(event, { sessionId: resolvedSessionId! });
        } catch (error) {
          handleError(error);
        }
      };

      // No cleanup needed - backend manages session lifecycle via SSE
      const invokeProvider = async () => {
        const shouldEnableDesktopStream = streamPreferences.app || streamPreferences.desktop;
        let firstEventReceived = false;
        let firstEventTimeoutId: number | null = null;
        const streamStartTime = performance.now();
        console.log(
          `⏱️ [FE:TIMING] Pre-stream setup: ${(streamStartTime - feTimingStart).toFixed(0)}ms`
        );

        firstEventTimeoutId = window.setTimeout(() => {
          if (firstEventReceived || controller.signal.aborted) {
            return;
          }
          console.warn('⚠️ [ChatDialogController] No SSE events received (timeout).');
          try {
            controller.abort();
          } catch {
            /* ignore */
          }
          clearStopLatch();
          setLoading(false);
          if (resolvedSessionId) {
            markSessionActive(resolvedSessionId, {
              isStreaming: false,
              lastActivity: Date.now(),
            });
          }
        }, 15000);

        await streamProviderInvocation({
          agentId,
          body: {
            // Don't pass provider - let backend derive from agent/system settings
            query: messageWithSystemPrompt,
            ...(attachments && attachments.length > 0
              ? {
                  attachments: attachments.map(attachment => ({
                    name: attachment.name,
                    mimeType: attachment.mimeType,
                    size: attachment.size,
                    base64: attachment.base64,
                    // Window identity metadata
                    ...(attachment.appId ? { appId: attachment.appId } : {}),
                    ...(attachment.appName ? { appName: attachment.appName } : {}),
                    ...(attachment.windowId ? { windowId: attachment.windowId } : {}),
                    ...(attachment.tabId ? { tabId: attachment.tabId } : {}),
                    ...(attachment.tabName ? { tabName: attachment.tabName } : {}),
                    ...(attachment.windowName ? { windowName: attachment.windowName } : {}),
                    ...(attachment.appIcon ? { appIcon: attachment.appIcon } : {}),
                  })),
                }
              : {}),
            sessionId: resolvedSessionId ?? undefined,
            // Don't pass model - let backend derive from agent/system settings
            suppressUserMessageLog,
            enableBrowserStream: streamPreferences.browser,
            enableDesktopStream: shouldEnableDesktopStream,
            enableBrowserStreaming: streamPreferences.browser,
            enableDesktopStreaming: shouldEnableDesktopStream,
            // Voice mode prompts LLM to use speak tool for responses
            ...(voiceMode ? { voiceMode: true } : {}),
          },
          signal: controller.signal,
          onStart: streamId => {
            activeStreamIdRef.current = streamId;
            console.log(
              `⏱️ [FE:TIMING] Stream connection opened: ${(performance.now() - streamStartTime).toFixed(0)}ms`
            );
          },
          onEvent: event => {
            if (!firstEventReceived) {
              firstEventReceived = true;
              if (firstEventTimeoutId !== null) {
                clearTimeout(firstEventTimeoutId);
                firstEventTimeoutId = null;
              }
              const now = performance.now();
              console.log(
                `⏱️ [FE:TIMING] First SSE event (${event?.type}): ${(now - streamStartTime).toFixed(0)}ms`
              );
              console.log(
                `⏱️ [FE:TIMING] Total TTFT (from handleStream start): ${(now - feTimingStart).toFixed(0)}ms`
              );
              // Calculate total time from button press if available
              const sendPressedAt = (window as any).__lastSendPressedAt;
              if (sendPressedAt) {
                console.log(
                  `⏱️ [FE:TIMING] Total TTFT (from button press): ${(now - sendPressedAt).toFixed(0)}ms`
                );
              }
            }
            // Track first raw output event (includes JSON metadata from Claude)
            if (event?.type === 'output' && !(window as any).__firstOutputLogged) {
              (window as any).__firstOutputLogged = true;
              const now = performance.now();
              const sendPressedAt = (window as any).__lastSendPressedAt;
              console.log(
                `⏱️ [FE:TIMING] First OUTPUT event (raw stdout): ${(now - streamStartTime).toFixed(0)}ms from stream start`
              );
              if (sendPressedAt) {
                console.log(
                  `⏱️ [FE:TIMING] First OUTPUT (from button press): ${(now - sendPressedAt).toFixed(0)}ms`
                );
              }
            }
            // Track first text_delta event - this is actual visible text!
            if (event?.type === 'text_delta' && !(window as any).__firstTextDeltaLogged) {
              (window as any).__firstTextDeltaLogged = true;
              const now = performance.now();
              const sendPressedAt = (window as any).__lastSendPressedAt;
              console.log(
                `⏱️ [FE:TIMING] 🔤 First TEXT_DELTA (visible text): ${(now - streamStartTime).toFixed(0)}ms from stream start`
              );
              if (sendPressedAt) {
                console.log(
                  `⏱️ [FE:TIMING] 🔤 First TEXT_DELTA (from button press): ${(now - sendPressedAt).toFixed(0)}ms`
                );
              }
            }
            processEventWrapper(event);
          },
        });
        console.log(
          `⏱️ [FE:TIMING] Stream complete: ${(performance.now() - streamStartTime).toFixed(0)}ms`
        );
        if (firstEventTimeoutId !== null) {
          clearTimeout(firstEventTimeoutId);
        }
      };

      try {
        const maxRetries = 1;
        const retryDelayMs = 10000;

        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          try {
            await invokeProvider();
            await hydrateSession(resolvedSessionId, { force: true });
            break;
          } catch (error) {
            const domExceptionCtor: typeof DOMException | undefined =
              typeof DOMException !== 'undefined' ? DOMException : undefined;
            const isAbortError =
              (domExceptionCtor &&
                error instanceof domExceptionCtor &&
                error.name === 'AbortError') ||
              (error instanceof Error && error.name === 'AbortError');

            if (isAbortError) {
              handleError(error);
              break;
            }

            const hasRetryRemaining = attempt < maxRetries;
            if (!hasRetryRemaining) {
              handleError(error);
              break;
            }

            console.warn(
              `⚠️ [ChatDialogController] Provider invocation failed, retrying in ${Math.round(
                retryDelayMs / 1000
              )}s (attempt ${attempt + 1}/${maxRetries + 1})...`,
              error
            );

            if (resolvedSessionId) {
              retryBackoffSessionsRef.current.add(resolvedSessionId);
              markSessionActive(resolvedSessionId, {
                isStreaming: false,
                lastActivity: Date.now(),
              });
            }

            try {
              await new Promise(resolve => setTimeout(resolve, retryDelayMs));
            } finally {
              if (resolvedSessionId) {
                retryBackoffSessionsRef.current.delete(resolvedSessionId);
              }
            }

            if (controller.signal.aborted) {
              return;
            }

            if (resolvedSessionId) {
              markSessionActive(resolvedSessionId, {
                isStreaming: false,
                lastActivity: Date.now(),
              });
            }
          }
        }
      } finally {
        if (resolvedSessionId) {
          retryBackoffSessionsRef.current.delete(resolvedSessionId);
        }
        if (activeStreamControllerRef.current === controller) {
          activeStreamControllerRef.current = null;
        }
        // Reset the send guard so user can send again
        isSendingRef.current = false;
        const didReceiveEvents = receivedStreamEvent;
        // Session state is managed by SSE stream - isChatActive derives from that.
        // Fallback: if session_stop wasn't received via SSE within 2 seconds of
        // the HTTP response completing, reset loading to prevent stuck UI.
        const capturedSessionId = resolvedSessionId;
        setTimeout(() => {
          // Check current store state for session status
          const currentStoreState = useSessionStreamingStore.getState();
          const activeEntry = capturedSessionId
            ? currentStoreState.activeSessions[capturedSessionId]
            : undefined;
          const isStillActive = Boolean(activeEntry && activeEntry.isStreaming && didReceiveEvents);
          // Reset loading if session ended or is no longer active
          if (sessionEndedRef.current || !isStillActive) {
            setLoading(false);
          }
          if (!didReceiveEvents && capturedSessionId) {
            markSessionActive(capturedSessionId, {
              isStreaming: false,
              lastActivity: Date.now(),
            });
          }
        }, 2000);
      }
    },
    [
      resolvedAgent?.name,
      agentId,
      currentSession,
      hydrateSession,
      processStreamEvent,
      sessionId,
      forkedFromSessionId,
      initialSession?.id,
      normalizeSessionId,
      showError,
      info,
      queueMessageToSession,
      streamPreferences.browser,
      streamPreferences.app,
      streamPreferences.desktop,
      streamPreferences.terminal,
      onAutoLaunchComplete,
      sessionApiConfig,
      clearLiveStream,
      clearStopLatch,
      agentSystemPrompt,
      initializeSessionFromConversation,
      effectiveModel,
      resolvedApiAgent,
      markSessionActive,
      handleRejectTool,
      endedSessionsMap,
      updateAwaitingUserMessageState,
      providerQuotaDialog,
      providerQuotaDialogOpen,
      promoteSketchAttachmentStreams,
    ]
  );

  const handleSendMessage = useCallback(
    async (options?: { attachments?: AttachmentPayload[] | null }) => {
      const trimmed = message.trim();
      if (!trimmed) return;

      const attachments =
        Array.isArray(options?.attachments) && options.attachments.length > 0
          ? options.attachments
          : undefined;

      setMessage('');
      await handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
        attachments,
      });
    },
    [resolvedAgent?.name, agentId, handleStream, message]
  );

  const sendTextMessage = useCallback(
    async (text: string, options?: { attachments?: AttachmentPayload[] | null }) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      const attachments =
        Array.isArray(options?.attachments) && options.attachments.length > 0
          ? options.attachments
          : undefined;

      await handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
        attachments,
      });
    },
    [resolvedAgent?.name, agentId, handleStream]
  );

  const restartWithMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      await handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
        suppressUserMessageLog: true,
        recordUserMessage: false,
      });
    },
    [resolvedAgent?.name, agentId, handleStream]
  );

  // Send a voice transcription as a chat message (bypasses message state)
  // Passes voiceMode: true so the LLM knows to use the speak tool
  const sendVoiceMessage = useCallback(
    async (text: string, options?: { attachments?: AttachmentPayload[] | null }) => {
      const trimmed = text.trim();
      if (!trimmed) return;

      const attachments =
        Array.isArray(options?.attachments) && options.attachments.length > 0
          ? options.attachments
          : undefined;

      await handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
        voiceMode: true,
        attachments,
      });
    },
    [resolvedAgent?.name, agentId, handleStream]
  );

  const handleQueueMessage = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      return;
    }

    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    if (!activeSessionId) {
      showError('Start the session before queuing a message.');
      return;
    }

    // Check if session is still active - if not, fall back to sending as follow-up
    const storeState = useSessionStreamingStore.getState();
    const isSessionActive = storeState.isActive(activeSessionId);

    if (!isSessionActive) {
      // Session is no longer active - fall back to sending as follow-up message
      console.log(
        '📤 [ChatDialog] Session inactive, sending queued message as follow-up:',
        activeSessionId
      );
      setMessage('');
      await handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
      });
      return;
    }
    await queueMessageToSession(trimmed, {
      sessionId: activeSessionId,
      clearInput: true,
      toolReason: 'UI: Queue message for next tool response',
      toast: 'Message queued for next tool response.',
    });
  }, [
    agentId,
    currentSession?.id,
    handleStream,
    message,
    resolvedAgent?.name,
    sessionId,
    sessionIdRef,
    setMessage,
    showError,
    queueMessageToSession,
  ]);

  // Queue a pending user message that will be injected into the next tool response as x_aglit_user_msg
  // Uses the same chat tool as handleQueueMessage for consistency
  // Falls back to sending as follow-up if session has ended
  const handleQueuePendingMessage = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      return;
    }

    const activeSessionId = sessionIdRef.current ?? sessionId ?? currentSession?.id ?? null;
    if (!activeSessionId) {
      showError('No active session to queue message for.');
      return;
    }

    // Check if session is still active - if not, fall back to sending as follow-up
    const storeState = useSessionStreamingStore.getState();
    const isSessionActive = storeState.isActive(activeSessionId);

    if (!isSessionActive) {
      // Session is no longer active - fall back to sending as follow-up message
      console.log(
        '📤 [ChatDialog] Session inactive, sending pending message as follow-up:',
        activeSessionId
      );
      setMessage('');
      await handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
      });
      return;
    }
    await queueMessageToSession(trimmed, {
      sessionId: activeSessionId,
      clearInput: true,
      toolReason: 'UI: Queue pending message for next tool response',
      toast: 'Message queued for next tool response.',
    });
  }, [
    agentId,
    currentSession?.id,
    handleStream,
    message,
    resolvedAgent?.name,
    sessionId,
    sessionIdRef,
    setMessage,
    showError,
    queueMessageToSession,
  ]);

  useEffect(() => {
    if (!isOpen || !autoLaunch || autoLaunchTriggeredRef.current) {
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
        Array.isArray(initialAttachments) && initialAttachments.length > 0
          ? initialAttachments
          : undefined,
    });
  }, [autoLaunch, handleStream, initialAttachments, isOpen]);

  const resolveActivityTimestamp = useCallback((entry: LiveStream): number => {
    // Priority 1: Use latestAnnotationTimestamp (last tool activity time)
    if (
      typeof entry.latestAnnotationTimestamp === 'number' &&
      Number.isFinite(entry.latestAnnotationTimestamp)
    ) {
      return entry.latestAnnotationTimestamp;
    }

    // Priority 2: Use last annotation timestamp from array (last tool activity time)
    if (entry.annotations && entry.annotations.length > 0) {
      const latestAnnotation = entry.annotations[entry.annotations.length - 1];
      if (latestAnnotation && typeof latestAnnotation.timestamp === 'number') {
        return latestAnnotation.timestamp;
      }
    }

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

    // Final fallback: 0 (session start time not available here)
    return 0;
  }, []);

  const liveStreams = useMemo(() => {
    const storeEntries = liveStreamMap ? Object.values(liveStreamMap) : [];
    if (storeEntries.length === 0) {
      return [];
    }
    return [...storeEntries].sort(
      (a, b) => resolveActivityTimestamp(b) - resolveActivityTimestamp(a)
    );
  }, [liveStreamMap, resolveActivityTimestamp]);

  useEffect(() => {
    const targetSessionId = sessionId ?? currentSession?.id ?? null;
    const targetAgentId = currentSession?.agentId ?? agentId ?? null;
    const snapshots = targetSessionId
      ? sessionContextRef.current[targetSessionId]?.liveStreamSnapshots
      : undefined;
    if (!targetSessionId || !targetAgentId || !snapshots) {
      return;
    }
    // Only apply snapshots for historical/ended sessions, not live ones
    // Live sessions get their data from SSE events directly
    const isLiveSession = storeActiveSession && !storeSessionEnded && !storeSessionStopped;
    if (isLiveSession) {
      return;
    }
    applySnapshotsToLiveStreamStore(targetSessionId, targetAgentId, snapshots, {
      assumeFinalized: true,
    });
    if (sessionContextRef.current[targetSessionId]) {
      sessionContextRef.current[targetSessionId] = {
        ...sessionContextRef.current[targetSessionId],
        liveStreamSnapshots: undefined,
      };
    }
  }, [
    applySnapshotsToLiveStreamStore,
    sessionId,
    agentId,
    currentSession?.id,
    currentSession?.agentId,
    storeActiveSession,
    storeSessionEnded,
    storeSessionStopped,
  ]);

  useEffect(() => {
    if (!sessionId) {
      return;
    }
    if (!isOpen) {
      delete processedEventCursorsRef.current[sessionId];
      delete liveProcessedEventBufferRef.current[sessionId];
      delete lastLiveEventSignatureRef.current[sessionId];
    }
  }, [isOpen, sessionId]);

  useEffect(() => {
    const targetSessionId = sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
    const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId || !targetAgentId) {
      return;
    }

    let unsubscribed = false;

    const ensureSubscription = () => {
      if (unsubscribed) {
        return;
      }

      if (!sessionEventsManager.isSubscribed(targetSessionId)) {
        sessionEventsManager.subscribeToSession(targetSessionId, targetAgentId).catch(error => {
          console.warn('[ChatDialogController] Failed to subscribe to session events', {
            targetSessionId,
            targetAgentId,
            error,
          });
        });
      }
    };

    ensureSubscription();

    const interval = window.setInterval(() => {
      ensureSubscription();
    }, 30_000);

    return () => {
      unsubscribed = true;
      window.clearInterval(interval);
      if (sessionEventsManager.isTracking(targetSessionId)) {
        sessionEventsManager.unsubscribeFromSession(targetSessionId);
      }
    };
  }, [
    sessionId,
    currentSession?.id,
    currentSession?.agentId,
    agentId,
    resolvedAgent?.id,
    storeSessionKey,
    storeSessionEnded,
    storeSessionStopped,
    storeSessionActiveStatus,
    pendingToolApproval?.id,
  ]);

  // Subscribe to session events from sessionEventsManager
  // This ensures we receive events even when dialog is closed
  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }

    const processPendingEvents = () => {
      const events = sessionEventsManager.getSessionEvents(targetSessionId) as StreamEvent[];
      if (!events || events.length === 0) {
        return;
      }

      const currentCursor = sessionEventsManager.getEventCursor(targetSessionId);
      let processedCursor = processedEventCursorsRef.current[targetSessionId] ?? 0;
      if (processedCursor > currentCursor) {
        processedCursor = 0;
      }

      const startIndex = getUnprocessedSessionEventStartIndex(
        events.length,
        currentCursor,
        processedCursor
      );

      for (let index = startIndex; index < events.length; index += 1) {
        const event = events[index];
        const signature = serializeEvent(event);
        if (signature) {
          const buffer = liveProcessedEventBufferRef.current[targetSessionId];
          if (buffer && buffer.has(signature)) {
            continue;
          }
        }

        try {
          processStreamEventRef.current(event, { sessionId: targetSessionId });
        } catch (error) {
          console.warn(`⚠️ [Dialog] Failed to process event:`, error);
        }
      }

      processedEventCursorsRef.current[targetSessionId] = currentCursor;
    };

    processPendingEvents();

    const unsubscribe = sessionEventsManager.subscribe(eventSessionId => {
      if (eventSessionId !== targetSessionId) {
        return;
      }
      processPendingEvents();
    });

    return () => {
      unsubscribe();
      // Keep processedEventCursorsRef to avoid reprocessing old events when dialog reopens.
      delete liveProcessedEventBufferRef.current[targetSessionId];
      delete lastLiveEventSignatureRef.current[targetSessionId];
    };
  }, [sessionId, initialSession?.id, storeSessionKey]);

  // Recovery: restore pending approval dialog after SSE reconnection or component remount
  // from tool execution records only.
  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }

    if (pendingToolApproval?.status === 'pending' && wasResolvedApproval(pendingToolApproval.id)) {
      setPendingToolApproval(null);
    }

    const storePausedAction = storeActiveSession?.pausedAction ?? null;
    if (
      storePausedAction &&
      storePausedAction.status === 'pending' &&
      !wasResolvedApproval(storePausedAction.id)
    ) {
      const normalizedStorePausedAction: SessionPausedAction = {
        ...storePausedAction,
        createdAt: ensureDate(storePausedAction.createdAt ?? Date.now()),
        ...(storePausedAction.updatedAt
          ? { updatedAt: ensureDate(storePausedAction.updatedAt) }
          : {}),
      };
      if (
        pendingToolApproval?.id !== normalizedStorePausedAction.id ||
        pendingToolApproval?.status !== normalizedStorePausedAction.status
      ) {
        setPendingToolApproval(normalizedStorePausedAction);
      }
      return;
    }

    const pendingExecutionCandidates = (() => {
      const candidates = [
        ...(currentSession?.toolExecutions ?? []),
        ...(initialSession?.toolExecutions ?? []),
      ];
      if (candidates.length <= 1) {
        return candidates;
      }
      const dedupedById = new Map<string, ToolExecutionRecord>();
      const withoutId: ToolExecutionRecord[] = [];
      for (const execution of candidates) {
        if (typeof execution.id === 'string' && execution.id.trim().length > 0) {
          dedupedById.set(execution.id, execution);
        } else {
          withoutId.push(execution);
        }
      }
      return [...dedupedById.values(), ...withoutId];
    })();
    const pendingExecutions = pendingExecutionCandidates.filter(execution => {
      if (!isPendingApprovalExecution(execution)) {
        return false;
      }
      if (typeof execution.id === 'string' && execution.id.trim().length > 0) {
        if (wasResolvedApproval(execution.id.trim())) {
          return false;
        }
      }
      const parentExecutionId = resolveExecuteToolsParentExecutionId(
        execution.metadata && typeof execution.metadata === 'object'
          ? (execution.metadata as Record<string, unknown>)
          : null
      );
      if (parentExecutionId && wasResolvedApproval(parentExecutionId)) {
        return false;
      }
      return true;
    });
    if (pendingExecutions.length > 0) {
      const latestPendingExecution =
        [...pendingExecutions].reverse().find(isExecuteToolsPendingExecution) ??
        pendingExecutions[pendingExecutions.length - 1];
      const fallbackApproval = buildPausedActionFromPendingExecution({
        execution: latestPendingExecution,
        agentId: currentSession?.agentId ?? agentId,
        sessionId: currentSession?.id ?? sessionId ?? targetSessionId,
      });
      if (
        fallbackApproval &&
        !wasResolvedApproval(fallbackApproval.id) &&
        (pendingToolApproval?.id !== fallbackApproval.id ||
          pendingToolApproval?.status !== fallbackApproval.status)
      ) {
        setPendingToolApproval(fallbackApproval);
        return;
      }
    }

    const hasPendingApprovalHint = Boolean(
      storeActiveSession?.hasPendingApproval ||
      currentSession?.sessionContext?.hasPendingApproval ||
      initialSession?.sessionContext?.hasPendingApproval
    );
    if (!hasPendingApprovalHint) {
      delete pendingApprovalHydrationAttemptAtRef.current[targetSessionId];
      return;
    }

    // Remote reconnect race fallback: we may have hasPendingApproval=true but no pending tool
    // execution in the currently loaded window yet.
    if (!isOpen) {
      return;
    }
    const now = Date.now();
    const lastAttemptAt = pendingApprovalHydrationAttemptAtRef.current[targetSessionId] ?? 0;
    if (now - lastAttemptAt < 4000) {
      return;
    }
    pendingApprovalHydrationAttemptAtRef.current[targetSessionId] = now;
    void hydrateSession(targetSessionId, { force: true });
  }, [
    pendingToolApproval,
    storeActiveSession?.pausedAction,
    storeActiveSession?.hasPendingApproval,
    currentSession?.toolExecutions,
    currentSession?.sessionContext?.hasPendingApproval,
    currentSession?.id,
    currentSession?.agentId,
    agentId,
    sessionId,
    initialSession?.id,
    initialSession?.toolExecutions,
    initialSession?.sessionContext?.hasPendingApproval,
    storeSessionKey,
    pendingToolApproval?.id,
    pendingToolApproval?.status,
    wasResolvedApproval,
    hydrateSession,
    isOpen,
  ]);

  // Guard against stale paused-action rehydration for approvals that were already resolved locally.
  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    const pausedApprovalId = storeActiveSession?.pausedAction?.id ?? null;
    if (!targetSessionId || !pausedApprovalId) {
      return;
    }
    if (!wasResolvedApproval(pausedApprovalId)) {
      return;
    }
    clearPausedAction(targetSessionId);
    setPendingToolApproval(prev => (prev?.id === pausedApprovalId ? null : prev));
  }, [
    clearPausedAction,
    initialSession?.id,
    pendingToolApproval?.id,
    sessionId,
    storeActiveSession?.pausedAction?.id,
    storeSessionKey,
    wasResolvedApproval,
  ]);

  const sharedConversationSessionId =
    sessionId ?? initialSession?.id ?? storeSessionKey ?? currentSession?.id ?? null;
  // Cross-window sync: Subscribe only to the active shared session.
  // Subscribing to the full conversations map causes noisy sessions in other windows to
  // retrigger this controller and rebuild the local timeline unnecessarily.
  const sharedConversation = useSessionConversationStore(state =>
    sharedConversationSessionId ? (state.conversations[sharedConversationSessionId] ?? null) : null
  );
  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? initialSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      return;
    }

    if (!sharedConversation) {
      return;
    }

    // Check if shared store has more messages than our local session
    const localMessageCount = currentSession?.messages?.length ?? 0;
    const sharedMessageCount = sharedConversation.messages?.length ?? 0;
    const localToolCount = currentSession?.toolExecutions?.length ?? 0;
    const sharedToolCount = sharedConversation.toolExecutions?.length ?? 0;
    const providerSettingsChanged = !areProviderSettingsEqual(
      sharedConversation.sessionContext?.providerSettings,
      currentSession?.sessionContext?.providerSettings
    );

    const localTotal = localMessageCount + localToolCount;
    const sharedTotal = sharedMessageCount + sharedToolCount;

    // Never overwrite a richer local session with a poorer shared snapshot.
    if (currentSession?.id === targetSessionId && sharedTotal < localTotal) {
      return;
    }

    if (currentSession?.id === targetSessionId) {
      const sharedSignatures = new Set(
        (sharedConversation.messages ?? []).map(message => buildMessageSignature(message))
      );
      const localHasExtraMessages = (currentSession.messages ?? []).some(
        message => !sharedSignatures.has(buildMessageSignature(message))
      );
      if (localHasExtraMessages) {
        return;
      }
    }

    // Only sync if shared has more data, provider settings changed (with parity), or no local session.
    if (
      currentSession?.id === targetSessionId &&
      sharedTotal === localTotal &&
      !providerSettingsChanged
    ) {
      return;
    }

    // Initialize context from shared conversation so future SSE events work.
    // Avoid rebuilding the entire session event list on every shared-store update after
    // local event processing has already started; that full conversion is expensive and
    // can starve the overlay renderer during noisy runs.
    sessionContextRef.current[targetSessionId] = {
      sessionId: targetSessionId,
      agentId: sharedConversation.agentId,
      agentName: sharedConversation.agentName,
      sessionPath: sharedConversation.sessionPath ?? '',
      startTime: sharedConversation.startTime,
      sessionContext: sharedConversation.sessionContext,
      title: sharedConversation.title,
    };
    const existingEvents = sessionEventsRef.current[targetSessionId];
    if (!existingEvents || existingEvents.length === 0 || currentSession?.id !== targetSessionId) {
      sessionEventsRef.current[targetSessionId] = conversationToEvents(sharedConversation);
    }

    setCurrentSession(sharedConversation);
  }, [
    sessionId,
    initialSession?.id,
    storeSessionKey,
    sharedConversation,
    sharedConversationSessionId,
    currentSession,
    setCurrentSession,
  ]);

  const handleExamplePhraseClick = useCallback(
    (phrase: string) => {
      // E2E Frontend timing - mark the exact moment user clicks an example phrase
      const clickedAt = performance.now();
      console.log(`⏱️ [FE:TIMING] Example phrase clicked at ${new Date().toISOString()}`);
      (window as any).__lastSendPressedAt = clickedAt;
      (window as any).__firstOutputLogged = false;
      (window as any).__firstTextDeltaLogged = false;

      const trimmed = phrase.trim();
      if (!trimmed) {
        return;
      }
      setMessage('');
      void handleStream({
        message: ensureAskPrefix(resolvedAgent?.name ?? agentId, trimmed),
      });
    },
    [agentId, handleStream, resolvedAgent?.name]
  );

  const markSessionStoppedLocally = useCallback(
    (targetSessionId: string | null) => {
      if (!targetSessionId) {
        return;
      }

      // CRITICAL: Call store's markSessionStoppedLocally FIRST for persistent SSE override
      // This prevents stale "active" SSE events from reviving the session
      storeMarkSessionStoppedLocally(targetSessionId, { suppressEnded: true });
      clearPausedAction(targetSessionId);
      setPendingToolApproval(null);
      setApprovingToolId(null);
      setRejectingToolId(null);

      const liveStreamStoreState = useLiveStreamStore.getState();
      const existingStreams = liveStreamStoreState.streams[targetSessionId];
      if (existingStreams) {
        Object.values(existingStreams).forEach(entry => {
          if (!entry) {
            return;
          }
          const nextStatus = entry.status === 'error' ? 'error' : 'ended';
          if (entry.status !== nextStatus) {
            liveStreamStoreState.updateStream(targetSessionId, {
              ...entry,
              status: nextStatus,
              updatedAt: Date.now(),
            });
          }
        });
      }
      setCurrentSession(prevState =>
        prevState && prevState.id === targetSessionId
          ? {
              ...prevState,
              lastActivity: new Date(),
            }
          : prevState
      );
    },
    [
      clearPausedAction,
      setApprovingToolId,
      setCurrentSession,
      setRejectingToolId,
      setPendingToolApproval,
      storeMarkSessionStoppedLocally,
    ]
  );

  const abortStreaming = useCallback(async () => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
    if (!targetSessionId) {
      console.warn('⚠️ [abortStreaming] No session ID to stop');
      return;
    }

    // OPTIMISTIC UPDATE FIRST - mark stopped locally before backend call
    // This ensures UI shows stopped state immediately, ignoring any stale SSE events
    markSessionStoppedLocally(targetSessionId);

    // Set local abort flag IMMEDIATELY to suppress thinking banner flash
    // This takes effect before store updates propagate through React
    setLocallyAborted(true);

    const controller = activeStreamControllerRef.current;
    if (controller) {
      try {
        controller.abort();
      } catch (abortError) {
        console.warn('⚠️ [abortStreaming] Failed to abort active stream controller:', abortError);
      }
      activeStreamControllerRef.current = null;
    }

    // Reset local UI state IMMEDIATELY - don't wait for backend
    // This ensures the UI responds instantly to the stop action
    setLoading(false);
    setSlowTextFillerPending(false);
    setSlowTextFillerText('');
    setStreamingOutput('');
    syntheticFillerTextRef.current = null;
    clearStopLatch();

    // Then notify backend (UI already updated)
    try {
      if (ENABLE_SESSION_DEBUG_LOGS) {
        sessionDebugLog(`🛑 [abortStreaming] Stopping session: ${targetSessionId}`);
      }
      const agentIdentifier = resolvedAgent?.id ?? agentId ?? null;
      try {
        // Preferred stop path: hard-stop API emits session_stop and terminates invocation.
        await chatAPI.stopChat(targetSessionId);
      } catch (stopApiError) {
        console.warn(
          '⚠️ [abortStreaming] stopChat API failed, falling back to p1_system stop_session:',
          stopApiError
        );
        await executeTool({
          toolName: 'p1_system',
          args: { action: 'stop_session', sessionId: targetSessionId },
          agentId: agentIdentifier ?? 'root-agent',
          x_aglit_ai_tool_reason: 'UI: Stop session fallback',
        });
      }
      if (ENABLE_SESSION_DEBUG_LOGS) {
        sessionDebugLog(`✅ [abortStreaming] Stop request sent for session: ${targetSessionId}`);
      }
    } catch (error) {
      console.error('❌ [abortStreaming] Failed to stop session:', error);
    }
  }, [
    resolveStopChatPath,
    resolvedAgent?.id,
    agentId,
    currentSession?.id,
    sessionId,
    storeSessionKey,
    clearStopLatch,
    markSessionStoppedLocally,
  ]);

  const hasMessages = (currentSession?.messages?.length ?? 0) > 0;
  const canSend = Boolean(message.trim()) && !queueSubmitting;
  const sessionMessages = currentSession?.messages ?? [];
  const activeHistoryPaging =
    currentSession?.id && historyPaginationBySession[currentSession.id]
      ? historyPaginationBySession[currentSession.id]
      : defaultHistoryPaginationState();
  const hasOlderHistory =
    activeHistoryPaging.hasOlderMessages || activeHistoryPaging.hasOlderToolExecutions;
  const loadingOlderHistory = activeHistoryPaging.loadingOlder;
  const approvalToolName =
    pendingToolApproval?.tool?.presentation?.resolvedToolId ??
    pendingToolApproval?.tool?.name ??
    'Tool Request';

  const clearErrorBanner = useCallback(() => setErrorBanner(null), []);

  const reconnectSession = useCallback(async () => {
    const targetSessionId = sessionIdRef.current ?? storeSessionKey ?? null;
    const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
    if (!targetSessionId) {
      return;
    }
    if (targetAgentId) {
      try {
        await sessionEventsManager.forceReconnect(targetSessionId, targetAgentId);
      } catch (error) {
        console.warn('[ChatDialogController] Failed to force reconnect session stream', {
          targetSessionId,
          targetAgentId,
          error,
        });
      }
    }
    await hydrateSession(targetSessionId, { force: true });
    setErrorBanner(null);
  }, [agentId, currentSession?.agentId, hydrateSession, resolvedAgent?.id, storeSessionKey]);

  // Auto-reconnect when error banner is set (for public/remote chat)
  useEffect(() => {
    if (!errorBanner || !isOpen) {
      return;
    }
    // Delay auto-reconnect to avoid rapid retry loops
    const timer = setTimeout(() => {
      void reconnectSession();
    }, 10000);
    return () => clearTimeout(timer);
  }, [errorBanner, isOpen, reconnectSession]);

  // Reconnect when page becomes visible after being backgrounded
  // Browsers throttle/pause SSE connections for background tabs
  useEffect(() => {
    if (typeof document === 'undefined' || !isOpen) {
      return;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && sessionIdRef.current) {
        void reconnectSession();
        const targetAgentId = currentSession?.agentId ?? agentId ?? resolvedAgent?.id ?? null;
        if (targetAgentId) {
          void sessionEventsManager
            .subscribeToSession(sessionIdRef.current!, targetAgentId)
            .catch(err => {
              console.warn(
                '[ChatDialogController] Failed to resubscribe on visibility change',
                err
              );
            });
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [agentId, currentSession?.agentId, isOpen, reconnectSession, resolvedAgent?.id]);

  // Keep the UI in "active" mode while a turn is genuinely in flight, even if
  // streaming flags momentarily drop between adjacent tool events.
  const isChatActive = storeSessionAlive || (effectiveLoading && !storeSessionEnded);
  const isStreamingOutputSyntheticFiller = isSyntheticFillerOutput(streamingOutput);

  return {
    message,
    setMessage,
    loading: effectiveLoading,
    sessionId,
    setSessionId, // Exposed for voice mode to set session ID and trigger SSE subscription
    currentSession,
    agent: resolvedAgent,
    agentConfig: resolvedApiAgent ?? null,
    examplePhrases,
    suggestedPhrases,
    streamingOutput,
    slowTextFillerText,
    isStreamingOutputSyntheticFiller,
    errorBanner,
    providerQuotaDialog,
    providerQuotaDialogOpen,
    dismissProviderQuotaDialog,
    openProviderQuotaDialog,
    pendingToolApproval,
    setPendingToolApproval, // Exposed for WebSocket event handling in voice mode
    approvingToolId,
    rejectingToolId,
    liveStreams,
    hasMessages,
    canSend,
    sessionMessages,
    approvalToolName,
    handleApproveTool,
    handleRejectTool,
    handleSendMessage,
    sendTextMessage,
    sendVoiceMessage,
    restartWithMessage,
    handleExamplePhraseClick,
    resetAndClose,
    clearErrorBanner,
    abortStreaming,
    isChatActive,
    streamPreferences,
    reconnectSession,
    handleQueueMessage,
    handleQueuePendingMessage,
    appendQueuedMessageLocally,
    queuedMessages,
    queuedPendingCount,
    queueing: queueSubmitting,
    refreshQueuedMessages,
    // Report as manually stopped immediately when locally aborted
    wasManuallyStoppedSession: wasManuallyStoppedSession || locallyAborted,
    hydratingSession,
    hasOlderHistory,
    loadingOlderHistory,
    loadOlderHistory,
    stopLatchActive,
    awaitingUserMessage,
    ensureSessionForVoice,
    syncSessionId,
    updateLocalSessionContext,
    acknowledgeApprovalResolution,
    forceHydrateLiveStreams,
  };
}
