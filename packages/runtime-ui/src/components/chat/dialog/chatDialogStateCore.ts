import type {
  Provider,
  ProviderModelSettings,
  SessionConversation,
  SessionTodoItem,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { shouldQueueTextInputForPendingApproval } from './useToolApproval';
import { ENABLE_SESSION_DEBUG_LOGS } from '../../../utils/debugFlags';
export {
  INITIAL_LATEST_TOOL_EXECUTION_LIMIT,
  INITIAL_SESSION_HISTORY_PAGE_SIZE,
  LIVE_STREAM_HYDRATION_TAIL,
  OLDER_SESSION_HISTORY_PAGE_SIZE,
} from '../../../constants/sessionHistoryPagination';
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

export const createChatStreamEventOwnerId = (
  cryptoApi: Pick<Crypto, 'randomUUID'> | undefined = typeof crypto !== 'undefined'
    ? crypto
    : undefined,
  now: () => number = Date.now,
  random: () => number = Math.random
): string => {
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  return `chat-stream-${now().toString(36)}-${random().toString(36).slice(2, 10)}`;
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

export const shouldReleaseApprovalRunState = (providerActive: boolean | undefined): boolean =>
  providerActive === false;

export const releaseApprovalRunStateIfInactive = (
  providerActive: boolean | undefined,
  release: () => void
): boolean => {
  if (!shouldReleaseApprovalRunState(providerActive)) {
    return false;
  }
  release();
  return true;
};

type ExecutionApprovalStatus = NonNullable<ToolExecutionRecord['approvalStatus']>;

export const normalizeApprovalStatus = (
  value: string | null | undefined
): ExecutionApprovalStatus | undefined => {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (
    normalized === 'pending' ||
    normalized === 'awaiting_approval' ||
    normalized === 'pending_approval'
  ) {
    return 'pending';
  }
  if (normalized === 'approved' || normalized === 'rejected') {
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

export const isAuthErrorMessage = (value: string): boolean => {
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return AUTH_ERROR_TOKENS.some(token => normalized.includes(token));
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
  'p1_desktop_move_cursor',
  'p1_desktop_type',
  'p1_desktop_view_application',
  'p1_desktop_scroll',
  'p1_browser_click',
  'p1_browser_type',
  'p1_browser_navigate',
]);
export const SESSION_HYDRATION_FORCE_COOLDOWN_MS = 1200;
export const SESSION_CONVERSATION_CACHE_TTL_MS = 120_000;

export const resolveAuthoritativePausedAction = (conversation: {
  pausedAction?: SessionConversation['pausedAction'];
}): SessionConversation['pausedAction'] => conversation.pausedAction ?? null;

export const shouldSkipSessionHydrationFetch = ({
  cachedMessageCount,
  lastHydratedAt,
  now = Date.now(),
  ttlMs = SESSION_CONVERSATION_CACHE_TTL_MS,
}: {
  cachedMessageCount: number;
  lastHydratedAt?: number | null;
  now?: number;
  ttlMs?: number;
}): boolean => {
  if (cachedMessageCount <= 0) {
    return false;
  }
  const hydratedAt = typeof lastHydratedAt === 'number' ? lastHydratedAt : 0;
  if (!Number.isFinite(hydratedAt) || hydratedAt <= 0) {
    return false;
  }
  return now - hydratedAt < ttlMs;
};
export const RECENT_TOOL_HYDRATION_FORCE_COOLDOWN_MS = 1200;
export const STREAM_STALE_BASE_MS = 15000;
export const STREAM_STALE_WITH_TEXT_MS = 20000;
export const STREAM_STALE_WHILE_RECONNECTING_MS = 6000;
export const STREAM_RECOVERY_RETRY_MS = 10000;
export const TEXT_CHAT_SLOW_FILLER_VARIATIONS = [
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

export const logRecentChatDebug = (message: string, payload?: Record<string, unknown>): void => {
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

export const areEquivalentTextChatFillerPhrases = (left: string, right: string): boolean =>
  normalizeTextChatFillerPhrase(left) === normalizeTextChatFillerPhrase(right);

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

// Only current-turn output suppresses a waiting indicator. Earlier replies must
// not make subsequent user turns appear idle.
export const hasAssistantThoughtAfterLastUser = (
  messages: Parameters<typeof hasAnyAssistantMessage>[0]
): boolean => {
  if (!Array.isArray(messages)) return false;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.hidden === true) continue;
    if (message.role === 'user') return false;
    if (message.role === 'assistant' && hasAssistantDisplayableContent(message)) return true;
  }
  return false;
};

type QueuedTodoSnapshot = {
  items: SessionTodoItem[];
  pendingCount: number;
  fetchedAt: number;
};

export const queuedTodoRefreshInflight = new Map<string, Promise<QueuedTodoSnapshot | null>>();
export const queuedTodoRefreshCache = new Map<string, QueuedTodoSnapshot>();

const normalizeProviderSettings = (settings?: ProviderModelSettings | null) => ({
  chatProvider: settings?.chatProvider ?? null,
  chatModel: settings?.chatModel ?? null,
  visionProvider: settings?.visionProvider ?? null,
  visionModel: settings?.visionModel ?? null,
});

export const areProviderSettingsEqual = (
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

type OverlayCursorEvent =
  | { x: number; y: number; type: 'move'; durationMs?: number }
  | { x: number; y: number; type: 'click'; durationMs?: number }
  | null;

const readPoint = (
  args: Record<string, any>,
  xKey = 'x',
  yKey = 'y'
): { x: number; y: number } | null => {
  const x = args[xKey];
  const y = args[yKey];
  if (typeof x === 'number' && typeof y === 'number') {
    return { x, y };
  }
  return null;
};

const extractOverlayCursorEvent = (
  toolName: string,
  args: Record<string, any> | undefined
): OverlayCursorEvent => {
  if (!args) {
    return null;
  }

  const point =
    readPoint(args, 'screenX', 'screenY') ??
    readPoint(args, 'x', 'y') ??
    readPoint(args, 'toX', 'toY') ??
    readPoint(args, 'endX', 'endY');
  if (!point) {
    return null;
  }

  const durationMs = typeof args.durationMs === 'number' ? args.durationMs : undefined;
  const action = typeof args.action === 'string' ? args.action.toLowerCase() : '';
  const normalizedToolName = toolName.toLowerCase();
  const isClickAction =
    action === 'click' ||
    action === 'double_click' ||
    normalizedToolName.includes('click') ||
    normalizedToolName.endsWith('_tap');

  if (isClickAction) {
    return { ...point, type: 'click', durationMs };
  }
  return { ...point, type: 'move', durationMs };
};

/**
 * Forward session events to the avatar overlay window if active.
 * Uses the Electron IPC bridge to communicate with the overlay.
 * Also draws borders for tool executions with coordinate data.
 */
export const forwardEventToAvatarOverlay = (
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

    const cursorEvent = extractOverlayCursorEvent(toolName, args);
    if (cursorEvent?.type === 'click' && electronAPI.avatarMode.cursorClick) {
      electronAPI.avatarMode.cursorClick({
        x: cursorEvent.x,
        y: cursorEvent.y,
        durationMs: cursorEvent.durationMs,
      });
    } else if (cursorEvent?.type === 'move' && electronAPI.avatarMode.cursorMove) {
      electronAPI.avatarMode.cursorMove({
        x: cursorEvent.x,
        y: cursorEvent.y,
        durationMs: cursorEvent.durationMs,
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
export const debugLogToMain = (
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
