import {
  useEffect,
  useState,
} from 'react';

import type {
  AgentSecurityConfig,
  LiveStream,
  Provider,
  ProviderModelSettings,
  SessionBugReport,
  SessionConversation,
  SessionMessage,
  SessionPausedAction,
  SessionTodoItem,
  ToolId,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import {
  createToolPresentation,
  isValidToolId,
  sanitizeBugReports,
} from '@aglit-ai/types';
import type { ChatAgentSummary } from './types';
import {
  resolveToolApprovalSignal,
  shouldQueueTextInputForPendingApproval,
} from './useToolApproval';
import type { ApiAgent } from '../../../types/api';
import type { Agent } from '../../../stores/agentStore';
import {
  useLiveStreamStore,
  type SessionStreamMap,
} from '../../../stores/liveStreamStore';
import { ENABLE_SESSION_DEBUG_LOGS } from '../../../utils/debugFlags';
import { openExternalUrl } from '../../../utils/externalLinks';
import { resolveToolReason } from '../utils/toolReason';
import { normalizeToolIdentifier } from '../toolIdentifiers';

export const LIVE_STREAM_HYDRATION_TAIL = 120;
export const OLDER_SESSION_HISTORY_PAGE_SIZE = 40;
export const INITIAL_SESSION_HISTORY_PAGE_SIZE = 80;
const TRAILING_PARENTHETICAL_SUFFIX_REGEX = /^(.*?)(?:\s*\(([^()]+)\))\s*$/;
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

const normalizeCompanyToken = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

const readManagedSourceRecord = (input: Agent | ApiAgent): Record<string, unknown> | null => {
  const raw = (input as { managedSource?: unknown }).managedSource;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
};

const shouldStripManagedAssistantSuffix = (
  suffix: string,
  input: Agent | ApiAgent
): boolean => {
  const normalizedSuffix = normalizeCompanyToken(suffix);
  if (!normalizedSuffix) {
    return false;
  }

  const managedSource = readManagedSourceRecord(input);
  const inputRecord = input as unknown as Record<string, unknown>;
  const candidates = [
    inputRecord.companyName,
    inputRecord.companyId,
    inputRecord.organizationName,
    inputRecord.organizationId,
    inputRecord.teamName,
    inputRecord.teamId,
    inputRecord.displayName,
    inputRecord.slug,
    managedSource?.companyName,
    managedSource?.companyId,
    managedSource?.organizationName,
    managedSource?.organizationId,
    managedSource?.teamName,
    managedSource?.teamId,
    managedSource?.displayName,
    managedSource?.slug,
  ]
    .map(normalizeCompanyToken)
    .filter(Boolean);

  for (const candidate of candidates) {
    if (candidate === normalizedSuffix) {
      return true;
    }
    if (candidate.length >= 3 && normalizedSuffix.includes(candidate)) {
      return true;
    }
    if (normalizedSuffix.length >= 3 && candidate.includes(normalizedSuffix)) {
      return true;
    }
  }

  const normalizedHint = [
    (input as { id?: unknown }).id,
    inputRecord.slug,
    managedSource?.slug,
    managedSource?.originalId,
  ]
    .map(normalizeCompanyToken)
    .filter(Boolean)
    .join(' ');
  if (normalizedSuffix === 'handshake' && normalizedHint.includes('handshake')) {
    return true;
  }

  return false;
};

const stripManagedAssistantCompanySuffix = (
  assistantName: string | undefined,
  input: Agent | ApiAgent
): string | undefined => {
  if (typeof assistantName !== 'string') {
    return assistantName;
  }
  const trimmed = assistantName.trim();
  if (!trimmed) {
    return trimmed;
  }
  const match = trimmed.match(TRAILING_PARENTHETICAL_SUFFIX_REGEX);
  if (!match) {
    return trimmed;
  }
  const baseName = match[1]?.trim();
  const suffix = match[2]?.trim();
  if (!baseName || !suffix) {
    return trimmed;
  }

  return shouldStripManagedAssistantSuffix(suffix, input) ? baseName : trimmed;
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

export const normalizeApprovalStatus = (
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

export const isAuthErrorMessage = (value: string): boolean => {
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
export const SESSION_HYDRATION_FORCE_COOLDOWN_MS = 1200;
export const RECENT_TOOL_HYDRATION_FORCE_COOLDOWN_MS = 1200;
export const STREAM_STALE_BASE_MS = 15000;
export const STREAM_STALE_WITH_TEXT_MS = 20000;
export const STREAM_STALE_WHILE_RECONNECTING_MS = 6000;
export const STREAM_RECOVERY_RETRY_MS = 10000;
const EXECUTING_TOOL_ACTIVE_GRACE_MS = 2 * 60 * 1000;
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

// Legacy name retained for existing call sites/tests.
export const hasAssistantThoughtAfterLastUser = hasAnyAssistantMessage;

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

export type StreamEvent = {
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

export const resolveToolDialogUpdate = (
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

export const toAgentSummary = (input: Agent | ApiAgent | null | undefined): ChatAgentSummary | null => {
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
    name: stripManagedAssistantCompanySuffix(input.name, input),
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

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

const stripLeadingRoleLabel = (value: string): string => {
  const trimmed = value.trimStart();
  if (/^(user|assistant):/i.test(trimmed)) {
    return trimmed.slice(trimmed.indexOf(':') + 1).trimStart();
  }
  return trimmed;
};

export const stripSystemPromptPrefix = (content: string): string => {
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

export const sanitizeConversationUserMessages = (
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

export const isExecuteToolsPendingApproval = (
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

export const isExecuteToolsPendingExecution = (execution: ToolExecutionRecord): boolean => {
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

export const resolveExecuteToolsParentExecutionId = (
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

export const buildPausedActionFromPendingExecution = ({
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

export const sanitizeBugReportPayload = (value: unknown): SessionBugReport[] | undefined => {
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

export type SessionEvent =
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

export type SessionContextSnapshot = {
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

export const defaultHistoryPaginationState = (): SessionHistoryPaginationState => ({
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

export const getConversationHistoryHydrationSignature = (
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

export const stripConversationSnapshots = (conversation: SessionConversation): SessionConversation => {
  const { liveStreamSnapshots: _liveStreamSnapshots, ...rest } = conversation;
  return rest as SessionConversation;
};

export const ensureDate = (value: Date | string | number): Date => {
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

export const resolveTimestampMs = (value: unknown): number => {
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

export const resolveLatestAssistantFinalMessageMs = (messages: SessionMessage[]): number | null => {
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

export const SYSTEM_TOOL_NAME = 'p1_system';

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

export const normalizeConversationToolExecutions = ({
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

export const insertSessionEventByTimestamp = (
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

export const insertMessageByTimestamp = (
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

export const conversationToEvents = (conversation: SessionConversation): SessionEvent[] => {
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

export const CLIENT_MESSAGE_ID_KEY = '__clientMessageId';

export const ensureClientMessageId = (message: SessionMessage): string => {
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

export const buildMessageSignature = (message: SessionMessage): string => {
  const content = typeof message.content === 'string' ? message.content.trim() : '';
  return `${message.role}:${content}`;
};

export const serializeEvent = (event: StreamEvent): string | null => {
  try {
    return JSON.stringify(event);
  } catch {
    return null;
  }
};

export const deriveToolExecutionId = (sessionId: string, payload: Partial<ToolStreamPayload>): string => {
  // Standardized: use payload.id as the canonical tool execution ID
  if (typeof payload.id === 'string' && payload.id.trim()) {
    return payload.id.trim();
  }
  // Generate a unique ID if none provided (should not happen with properly formed payloads)
  return `${sessionId}:tool:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
};

export const buildConversationFromEvents = (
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
export const snapshotToLiveStreamEvent = (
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

export const useSessionLiveStreams = (sessionId: string | null): SessionStreamMap | null => {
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

export const parseEventTimestamp = (value: unknown): Date => {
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

export const extractToolOutputText = (result: unknown): string | null => {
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
