import { AgentHintCard, toolReminderText } from './AgentHintCard';
import { ReplyAnnouncement } from './ReplyAnnouncement';
import { getNativeActionExecutions, groupNativeActionExecutions } from '../shared/nativeActionExecutions';
import {
  Fragment,
  type ReactNode,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {
  NativeUserInputRequest,
  SessionConversation,
  SessionMessage,
  SessionPausedAction,
  SessionTodoItem,
  TaskReassignmentActivity,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { isNativeApprovalPausedAction } from '@aglit-ai/types';
import { ArrowDown, ArrowRightLeft, ChevronLeft, ChevronRight } from 'lucide-react';

import analyticsService from '../../../analytics';
import { getRuntimeAPI } from '../../../api/runtime-api';
import { useAuth } from '../../../hooks/useAuth';
import { useTaskEmployeeDirectory } from '../../../hooks/useTaskEmployeeDirectory';
import { useTypedTranslation } from '../../../i18n';
import { useAgentStore } from '../../../stores/agentStore';
import { useSessionConversationStore } from '../../../stores/sessionConversationStore';
import { useSessionStreamingStore } from '../../../stores/sessionStreamingStore';
import { resolveToolPresentationModel } from '../../../stores/toolPresentationStore';
import { useVoiceSessionStore } from '../../../stores/voiceSessionStore';
import { resolveDisplayUserRequestText } from '../../../utils/conversationDisplayTitle';
import { ENABLE_TOOL_APPROVAL_DEBUG_LOGS } from '../../../utils/debugFlags';
import { resolveSessionTaskId } from '../../../utils/persistedTaskTitle';
import AssistantReasoningDialog from '../AssistantReasoningDialog';
import { ToolDetailDialog } from '../ToolDetailDialog';
import { UserActionChatDialogArea } from '../UserActionChatDialogCard';
import { NativeUserInputCard } from '../NativeUserInputCard';
import { canReplyToNativeInput, getPendingNativeInput, submitNativeInputAnswer } from '../nativeUserInputReply';
import { useChatSettingsStore } from '../dialog/chatSettingsStore';
import { ChatParticipantAvatar } from '../shared/ChatParticipantAvatar';
import { TaskActivityCard } from '../shared/TaskActivityCard';
import { isToolExecutionHiddenFromPill } from '../shared/ToolExecutionPill';
import { filterExecuteToolsChildExecutions } from '../shared/executeToolsModel';
import { isToolExecutionPendingOrExecuting } from '../shared/toolExecutionStatus';
import {
  compareToolsByTimelineAsc,
  compareToolsByTimelineDesc,
  isComposerDeliveryExecution,
  mergeTimelineToolExecutions as mergeTimelineToolExecutionRecord,
  resolveToolTimelineTimestamp,
  sortTimelineRecordsByTimestamp,
  toTimelineTimestampValue as toTimestampValue,
} from '../timelineModel';
import { normalizeToolIdentifier, resolveToolExecutionKey } from '../toolIdentifiers';
import { TaskAssignmentPreview } from '../tools/response/system/TaskAssignmentPreview';
import { TaskMessagePreview } from '../tools/response/system/TaskMessagePreview';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';
import { formatToolReasonText, resolveToolReason } from '../utils/toolReason';
import {
  UserInfoForSubstitution,
  resolveUserGivenName,
  stripAllTTSFormatting,
} from '../utils/ttsTextUtils';
import { ChatCard, getChatCardBubbleClass } from './ChatCard';
import { MessageItem } from './TextMessageItem';
import { TimelineRows } from './TimelineRows';
import {
  getChatCardKind,
  groupChatCards,
  isAgentOutputCard,
  isStandaloneActivityCard,
  keepAgentActivityTogether,
} from './chatCardModel';
import { isBackgroundChatFailure } from '@aglit-ai/runtime-api/provider/conversation-history';
import {
  resolveCompletedTodoProofItem,
  resolveCompletedTodoProofItemFromTodo,
  resolveCompletedTodoProofItemsFromMetadata,
} from './completedTodoProofItems';
import { getMessageAuthor } from './messageAuthor';
import { resolveSpeakProofAttachments } from './speakProofAttachment';
import { addTaskAssignmentEntries } from './taskAssignmentTimeline';
import { addTaskReassignmentEntries } from './taskReassignmentTimeline';
import { handleTimelineScrollInput, timelineWheelDeltaPixels } from './timelineScrollInput';
import { isTimelineAtBottom, resolveTimelineFollowing } from './timelineScrollPosition';
import { timelineScrollRestoration } from './timelineScrollRestoration';
import { fingerprintToolRecord } from './toolTimelineFingerprint';
import { useTextChatTimelineController } from './useTextChatTimelineController';
import { useTimelineActivityFollow } from './useTimelineActivityFollow';
import { useTimelineEntryMotion } from './useTimelineEntryMotion';

const resolveSystemAction = (
  args?: Record<string, unknown> | null,
  metadata?: Record<string, unknown> | null
): string => {
  const directAction = typeof args?.action === 'string' ? args.action.trim().toLowerCase() : '';
  if (directAction) {
    return directAction;
  }
  const metaAction =
    typeof metadata?.action === 'string' ? metadata.action.trim().toLowerCase() : '';
  if (metaAction) {
    return metaAction;
  }
  const hasFinalMessage =
    typeof args?.finalMessage === 'string' && args.finalMessage.trim().length > 0;
  return hasFinalMessage ? 'respond_to_user' : '';
};

const resolveSystemToolAction = (
  toolId: string,
  args?: Record<string, unknown> | null,
  metadata?: Record<string, unknown> | null
): string => {
  const action = resolveSystemAction(args, metadata);
  if (action) {
    return action;
  }
  const normalized = normalizeToolIdentifier(toolId);
  return normalized.startsWith('p1_system_') ? normalized.slice('p1_system_'.length) : '';
};

const isFinalizationSystemTool = (
  toolId: string,
  args?: Record<string, unknown> | null,
  metadata?: Record<string, unknown> | null
): boolean => {
  const normalized = normalizeToolIdentifier(toolId);
  if (normalized !== 'p1_system' && !normalized.startsWith('p1_system_')) {
    return false;
  }
  const action = resolveSystemToolAction(toolId, args, metadata);
  return action === 'speak' || action === 'respond_to_user' || action === 'request_clarification';
};

const isSystemMetadataUpdateTool = (
  toolId: string,
  args?: Record<string, unknown> | null,
  metadata?: Record<string, unknown> | null
): boolean => {
  const normalized = normalizeToolIdentifier(toolId);
  const isSystemTool = normalized === 'p1_system' || normalized.startsWith('p1_system_');
  if (!isSystemTool) {
    return false;
  }
  const action = resolveSystemToolAction(toolId, args, metadata);
  return action === 'view_action_input_schema' || action === 'view_tool_result';
};

const isActionableTimelineTool = (tool: ToolExecutionRecord): boolean => {
  const metadata =
    tool.metadata && typeof tool.metadata === 'object'
      ? (tool.metadata as Record<string, unknown>)
      : null;
  const toolId =
    (typeof tool.toolId === 'string' && tool.toolId.trim().length > 0
      ? tool.toolId
      : typeof tool.toolName === 'string'
        ? tool.toolName
        : typeof metadata?.resolvedToolId === 'string'
          ? (metadata.resolvedToolId as string)
          : '') ?? '';
  const args = (tool.arguments as Record<string, unknown> | undefined) ?? null;
  return (
    !isFinalizationSystemTool(toolId, args, metadata) &&
    !isSystemMetadataUpdateTool(toolId, args, metadata)
  );
};

const isToolExecutionInProgress = isToolExecutionPendingOrExecuting;

const isUserTimelineExecution = (tool: ToolExecutionRecord): boolean =>
  (tool.source ?? tool.metadata?.source) === 'user';

// ==================== Message Sanitization Helpers ====================

/**
 * Strips truncation notices from message text (e.g., "[Output truncated...]")
 */
const stripTruncationNotice = (text: string): string => {
  if (typeof text !== 'string') return '';
  // Remove common truncation patterns
  return text
    .replace(/\[Output truncated[^\]]*\]/gi, '')
    .replace(/\[Truncated[^\]]*\]/gi, '')
    .trim();
};

/**
 * Strips prepended system prompt markers from message text
 * Returns the cleaned text and whether anything was stripped
 */
const isCompletionProofNagMessage = (
  message: SessionConversation['messages'][number] | null | undefined
): boolean => {
  if (!message || message.role !== 'user') {
    return false;
  }
  const metadata =
    message.metadata && typeof message.metadata === 'object'
      ? (message.metadata as Record<string, unknown>)
      : null;
  if (metadata?.completionProofFollowUp === true) {
    return true;
  }
  const content = typeof message.content === 'string' ? message.content.trim() : '';
  const normalized = content.toLowerCase();
  // Historical nags used several bodies; hide any injected "completion proof for this" user bubble.
  return normalized.includes('the completion proof for this');
};

const stripPrependedSystemPrompt = (text: string): { text: string; stripped: boolean } => {
  if (typeof text !== 'string') return { text: '', stripped: false };

  // Pattern: messages that start with system prompt markers like "[System:" or similar
  const systemPromptPattern = /^\[System:[^\]]*\]\s*/i;
  const match = text.match(systemPromptPattern);

  if (match) {
    return { text: text.slice(match[0].length), stripped: true };
  }

  return { text, stripped: false };
};

const isAssistantFinalMessage = (message: SessionMessage | null | undefined): boolean =>
  Boolean(message && isAgentOutputCard(getChatCardKind(message)));

const isAssistantThoughtMessage = (message: SessionMessage | null | undefined): boolean =>
  Boolean(message && getChatCardKind(message) === 'thought');

const EXAMPLE_CAROUSEL_AUTO_SWIPE_INTERVAL_MS = 4200;
const TIMELINE_OLDER_HISTORY_TRIGGER_PX = 72;
// Idle time after a chat settles before fetching the next older page ahead of the reader.
const TIMELINE_OLDER_HISTORY_PREFETCH_DELAY_MS = 900;
const OLDER_HISTORY_FAILED_RETRY_SPACING_MS = 3000;
// Mount only the newest rows. Older loaded rows are rebuilt synchronously, with
// the reading position restored before paint, once the reader scrolls within
// TIMELINE_ROW_REVEAL_TRIGGER_PX of the top, so there is no loading state or
// flicker. Back at the bottom, the window trims to the newest rows again.
const TIMELINE_ROW_WINDOW = 12;
const TIMELINE_ROW_REVEAL_TRIGGER_PX = 1200;
const TOOL_DETAIL_FULL_DATA_SCAN_LIMIT = 200;

const defaultFormatTimestamp = (value: Date | string): string => {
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

// The server may replace the optimistic id. Use the same identity for
// deduplication, React reconciliation and scroll following.
const userClientId = (direct: unknown, nested: unknown): string =>
  (typeof direct === 'string' && direct.trim()) ||
  (typeof nested === 'string' ? nested.trim() : '');

export const buildTimelineItemKey = (
  sessionId: string,
  item: TextChatTimelineItem,
  _index: number
): string => {
  void _index;
  const timestampKey = item.timestamp instanceof Date ? item.timestamp.getTime() : item.timestamp;
  const keyPrefix = item.type === 'message' ? 'message' : item.type === 'agent-hint' ? 'hint' : 'tool';
  const data =
    item.data && typeof item.data === 'object' ? (item.data as Record<string, unknown>) : {};
  const metadata =
    data.metadata && typeof data.metadata === 'object'
      ? (data.metadata as Record<string, unknown>)
      : {};
  if (item.type === 'message' && data.role === 'user') {
    const clientId = userClientId(data.clientMessageId, metadata.clientMessageId);
    if (clientId) return `message-${sessionId}-user-client-${clientId}`;
  }
  const stableIdCandidates = [
    data.id,
    data.messageId,
    data.clientMessageId,
    metadata.id,
    metadata.messageId,
    metadata.clientMessageId,
  ];
  const stableId = stableIdCandidates.find(
    candidate => typeof candidate === 'string' && candidate.trim().length > 0
  ) as string | undefined;
  if (stableId) {
    return `${keyPrefix}-${sessionId}-${item.type}-${stableId.trim()}`;
  }
  const todoId = typeof metadata.todoId === 'string' ? metadata.todoId.trim() : '';
  if (todoId && (metadata.fromTodoCompletedTool === true || metadata.source === 'todo_completed')) {
    return `message-${sessionId}-todo-completed-${todoId}`;
  }
  const sequence = data.sequence ?? metadata.timelineSequence ?? metadata.sequence;
  if (typeof sequence === 'number' && Number.isFinite(sequence)) {
    return `${keyPrefix}-${sessionId}-seq-${sequence}`;
  }
  const role =
    typeof data.role === 'string' && data.role.trim().length > 0 ? data.role.trim() : 'entry';
  const messageType =
    typeof data.messageType === 'string' && data.messageType.trim().length > 0
      ? data.messageType.trim()
      : typeof metadata.messageType === 'string' && metadata.messageType.trim().length > 0
        ? metadata.messageType.trim()
        : 'message';
  const content = typeof data.content === 'string' ? data.content.trim().slice(0, 96) : '';
  if (timestampKey) {
    return `${keyPrefix}-${sessionId}-${role}-${messageType}-${timestampKey}-${content}`;
  }
  return `${keyPrefix}-${sessionId}-${role}-${messageType}-${content || 'fallback'}`;
};

const hasFullToolDataHydrated = (tool: ToolExecutionRecord | null | undefined): boolean => {
  if (!tool || typeof tool !== 'object') {
    return false;
  }
  const record = tool as ToolExecutionRecord & { fullToolData?: unknown };
  return record.fullToolData !== undefined && record.fullToolData !== null;
};

const isCustomToolExecution = (tool: ToolExecutionRecord): boolean =>
  normalizeToolIdentifier(tool.toolId || tool.toolName || '') === 'p1_custom';

const prioritizeFallbackTools = (sortedTools: ToolExecutionRecord[]): ToolExecutionRecord[] => {
  if (!sortedTools.some(isCustomToolExecution)) {
    return sortedTools;
  }
  const customTools = sortedTools.filter(isCustomToolExecution);
  const otherTools = sortedTools.filter(tool => !isCustomToolExecution(tool));
  return [...customTools, ...otherTools];
};

// ==================== Timeline Building ====================

/**
 * Builds timeline items from session data.
 * Currently only message items are rendered; tool executions show as pills within messages.
 */
// Module scope: buildTimelineItems and the reply announcement both read message text.
const resolveContentText = (content: unknown, depth = 0): string => {
  if (depth > 4 || content == null) {
    return '';
  }
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map(item => resolveContentText(item, depth + 1))
      .filter(Boolean)
      .join('\n');
  }
  if (typeof content === 'object') {
    const record = content as Record<string, unknown>;
    const directText =
      typeof record.text === 'string'
        ? record.text
        : typeof record.value === 'string'
          ? record.value
          : typeof record.output_text === 'string'
            ? record.output_text
            : typeof record.outputText === 'string'
              ? record.outputText
              : '';
    if (directText) {
      return directText;
    }
    const nestedContent = resolveContentText(record.content, depth + 1);
    if (nestedContent) {
      return nestedContent;
    }
    return resolveContentText(record.parts, depth + 1);
  }
  return '';
};
export function buildTimelineItems(
  session: SessionConversation | null,
  options?: {
    includeHiddenMessages?: boolean;
    hidePrewarmGreeting?: boolean;
    hasOlderHistory?: boolean;
    todos?: SessionTodoItem[];
  }
): TextChatTimelineItem[] {
  if (!session) return [];

  const items: TextChatTimelineItem[] = [];
  const includeHiddenMessages = options?.includeHiddenMessages === true;
  const hidePrewarmGreeting = options?.hidePrewarmGreeting === true;
  const timelineTools = groupNativeActionExecutions(session.toolExecutions ?? []);
  const userTools = filterExecuteToolsChildExecutions(timelineTools).filter(
    tool => isUserTimelineExecution(tool) && isActionableTimelineTool(tool)
  );
  const userToolKeys = new Set(userTools.map(tool => resolveToolExecutionKey(tool, 'user-tool')));
  const isUserTool = (tool: ToolExecutionRecord) =>
    userToolKeys.has(resolveToolExecutionKey(tool, 'user-tool'));
  const agentTools = timelineTools.filter(tool => !isUserTool(tool));
  const userActionKeys = new Set(userTools.flatMap(tool =>
    [tool, ...getNativeActionExecutions(tool)].map(action => resolveToolExecutionKey(action, 'user-tool'))
  ));
  const isUserAction = (tool: ToolExecutionRecord) =>
    userActionKeys.has(resolveToolExecutionKey(tool, 'user-tool'));
  const allMessages = (session.messages ?? []).map(message => {
    const tools = (message as AssistantChainMessage).tools;
    return message.role === 'assistant' && Array.isArray(tools) && tools.some(isUserAction)
      ? { ...message, tools: tools.filter(tool => !isUserAction(tool)) }
      : message;
  });
  const hasOlderMessages =
    options?.hasOlderHistory === true || session.sessionContext?.hasOlderMessages === true;
  // Causal event sequence is authoritative when persisted; timestamps only order legacy records
  // that predate explicit sequence metadata.
  const orderedMessages = sortTimelineRecordsByTimestamp(allMessages);
  const displayMessages = orderedMessages.filter((message, index) => {
    if (!includeHiddenMessages && (message.hidden === true || isCompletionProofNagMessage(message))) {
      return false;
    }
    const previous = orderedMessages[index - 1];
    return !(message.role === 'assistant' && previous?.role === 'assistant' &&
      (includeHiddenMessages || previous.hidden !== true) &&
      message.metadata?.persistedProviderFailure === true &&
      previous.metadata?.persistedProviderFailure === true &&
      message.metadata?.provider === previous.metadata?.provider &&
      message.metadata?.author?.id === previous.metadata?.author?.id &&
      typeof message.content === 'string' &&
      /^(Selected model account is unavailable|Preferred model account is unavailable for this provider)\n\n/.test(message.content) &&
      message.content === previous.content);
  });
  // Some older task launches saved their original request as a hidden row.
  // Keep the saved identity and author when displaying that message.
  if (!hasOlderMessages && !displayMessages.some(message => message.role === 'user')) {
    const savedRequest = allMessages.find(message =>
      message.role === 'user' &&
      message.hidden === true &&
      !isCompletionProofNagMessage(message) &&
      typeof message.content === 'string' &&
      message.metadata?.source !== 'agent_coordination' &&
      message.metadata?.source !== 'hidden_queued_user_message' &&
      message.metadata?.source !== 'task_provider_recovery' &&
      message.metadata?.source !== 'native_user_input_pending' &&
      ((message.metadata?.source === 'p1_chat' &&
        message.metadata.sourceDetail === 'background_task_execution' &&
        message.metadata.timelineSequence === 1) ||
        /(?:^|\n)(?:Task title:|User Request:)/i.test(message.content)) &&
      resolveDisplayUserRequestText(message.content)
    );
    if (savedRequest) {
      displayMessages.unshift({ ...savedRequest, hidden: false });
    }
  }
  const sourceMessages = displayMessages;
  const loadedHistoryStart = hasOlderMessages
    ? allMessages.reduce((earliest, message) => {
        if (message.metadata?.historyPageContextOnly === true || getChatCardKind(message) === 'todo-completion') {
          return earliest;
        }
        const timestamp = toTimestampValue(message.timestamp);
        return timestamp === null ? earliest : Math.min(earliest, timestamp);
      }, Number.POSITIVE_INFINITY)
    : Number.NEGATIVE_INFINITY;
  const hasVisibleUserMessage = sourceMessages.some(message => message.role === 'user');
  const hidePrewarmAssistant =
    !includeHiddenMessages &&
    session.sessionContext?.hiddenUntilUserMessage === true &&
    !hasVisibleUserMessage;
  const resolveToolTimestamp = (tool: ToolExecutionRecord): number =>
    resolveToolTimelineTimestamp(tool);
  const resolveTodoCompletionTimestamp = (tool: ToolExecutionRecord): number => {
    const metadata =
      tool.metadata && typeof tool.metadata === 'object'
        ? (tool.metadata as Record<string, unknown>)
        : null;
    const completionCandidates = [
      metadata?.completedAt,
      metadata?.finishedAt,
      metadata?.endedAt,
      metadata?.endTime,
      tool.timestamp,
    ];
    for (const candidate of completionCandidates) {
      const timestamp = toTimestampValue(candidate as Date | string | number | undefined);
      if (timestamp !== null) {
        return timestamp;
      }
    }
    return resolveToolTimestamp(tool);
  };
  const firstUserMessageTimestamp = sourceMessages.reduce<number | null>((earliest, message) => {
    if (message.role !== 'user') {
      return earliest;
    }
    const timestamp = toTimestampValue(message.timestamp);
    if (timestamp === null) {
      return earliest;
    }
    return earliest === null ? timestamp : Math.min(earliest, timestamp);
  }, null);
  const shouldSuppressPrewarmTool = (tool: ToolExecutionRecord): boolean => {
    if (!hidePrewarmGreeting) {
      return false;
    }
    if (firstUserMessageTimestamp === null) {
      return true;
    }
    const toolTimestamp = resolveToolTimestamp(tool);
    if (!Number.isFinite(toolTimestamp) || toolTimestamp <= 0) {
      return false;
    }
    return toolTimestamp < firstUserMessageTimestamp;
  };
  const stripNamespaceMarkers = (text: string): string => {
    if (!text || !text.includes('${')) return text;
    return text
      .replace(
        /\$\{(?:action|emotion|knowledge):[\w]+(?::[^}|]+)?(?:\s*\|\|\s*['"][^'"]+['"])?\}\s*/gi,
        ''
      )
      .replace(/\s{2,}/g, ' ')
      .trim();
  };
  const resolveToolAction = (tool: ToolExecutionRecord): string => {
    const argsAction =
      typeof (tool.arguments as Record<string, unknown> | undefined)?.action === 'string'
        ? ((tool.arguments as Record<string, unknown>)?.action as string)
        : '';
    const metaAction =
      typeof (tool.metadata as Record<string, unknown> | undefined)?.action === 'string'
        ? ((tool.metadata as Record<string, unknown>)?.action as string)
        : '';
    return argsAction || metaAction || '';
  };
  const resolveSpeakText = (tool: ToolExecutionRecord): string | null => {
    if (
      tool.isError === true ||
      tool.status === 'error' ||
      tool.toolExecutionContext?.status === 'error' ||
      tool.metadata?.status === 'error'
    )
      return null;
    const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
    const action = resolveToolAction(tool).toLowerCase();
    const isSpeakTool = normalizedToolId === 'p1_system' && action === 'speak';
    if (!isSpeakTool) {
      return null;
    }
    const rawArgs = tool.arguments as Record<string, unknown> | undefined;
    const rawText = typeof rawArgs?.text === 'string' ? rawArgs.text : '';
    const resultText =
      typeof (tool.result as Record<string, unknown> | undefined)?.text === 'string'
        ? ((tool.result as Record<string, unknown>)?.text as string)
        : '';
    const candidate = resultText.trim().length > 0 ? resultText : rawText;
    if (!candidate || candidate.trim().length === 0) {
      return null;
    }
    // Only the runtime can resolve agent knowledge into the spoken reply.
    if (/\$\{knowledge:/i.test(candidate)) return null;
    return stripNamespaceMarkers(candidate);
  };
  const resolveRespondToUserResultText = (tool: ToolExecutionRecord): string => {
    const result = tool.result as unknown;
    if (typeof result === 'string') {
      return result.trim();
    }
    if (result && typeof result === 'object') {
      const record = result as Record<string, unknown>;
      if (typeof record.content === 'string') {
        return record.content.trim();
      }
      if (Array.isArray(record.content)) {
        return record.content
          .map(part =>
            part &&
            typeof part === 'object' &&
            typeof (part as { text?: unknown }).text === 'string'
              ? ((part as { text: string }).text ?? '')
              : typeof part === 'string'
                ? part
                : ''
          )
          .join('\n')
          .trim();
      }
    }
    return '';
  };
  const isSuccessfulRespondToUserTool = (tool: ToolExecutionRecord): boolean => {
    if (tool.isError === true) {
      return false;
    }
    const resultText = resolveRespondToUserResultText(tool);
    const contextStatus =
      typeof tool.toolExecutionContext?.status === 'string'
        ? tool.toolExecutionContext.status.trim().toLowerCase()
        : '';
    const metadataStatus =
      typeof (tool.metadata as Record<string, unknown> | undefined)?.status === 'string'
        ? String((tool.metadata as Record<string, unknown>).status)
            .trim()
            .toLowerCase()
        : '';
    const status =
      typeof tool.status === 'string'
        ? tool.status.trim().toLowerCase()
        : contextStatus || metadataStatus;
    if (resultText === 'PENDING_APPROVAL' || status === 'error') {
      return false;
    }
    const rawArgs = tool.arguments as Record<string, unknown> | undefined;
    const finalMessageFromArgs =
      typeof rawArgs?.finalMessage === 'string' ? rawArgs.finalMessage.trim() : '';
    // respond_to_user stays executing while it waits for the next user turn. The reply text is
    // already in the tool arguments and must render immediately, not only after a full refresh.
    if (finalMessageFromArgs) {
      return true;
    }
    if (resultText === 'PENDING_EXECUTION') {
      return false;
    }
    if (
      status === 'error' ||
      status === 'executing' ||
      status === 'pending' ||
      status === 'running'
    ) {
      return false;
    }
    const waitingForUserResolved =
      (tool.metadata as Record<string, unknown> | undefined)?.waitingForUserResolved === true;
    if (waitingForUserResolved) {
      return true;
    }
    if (!resultText) {
      return status === 'completed' || status === 'success' || status === '';
    }
    if (/^(ok|success)$/i.test(resultText)) {
      return true;
    }
    if (resultText.startsWith('{') || resultText.startsWith('[')) {
      try {
        const parsed = JSON.parse(resultText) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return false;
        }
        if (parsed.success === false || parsed.isError === true || parsed.error) {
          return false;
        }
        return parsed.success === true || parsed.action === 'respond_to_user';
      } catch {
        return false;
      }
    }
    return false;
  };
  const resolveRespondToUserText = (tool: ToolExecutionRecord): string | null => {
    const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
    const action = resolveToolAction(tool).toLowerCase();
    if (normalizedToolId !== 'p1_system' || action !== 'respond_to_user') {
      return null;
    }
    if (!isSuccessfulRespondToUserTool(tool)) {
      return null;
    }
    const rawArgs = tool.arguments as Record<string, unknown> | undefined;
    const fromArgs = typeof rawArgs?.finalMessage === 'string' ? rawArgs.finalMessage.trim() : '';
    if (fromArgs) {
      return fromArgs;
    }
    const result = tool.result as Record<string, unknown> | undefined;
    const fromResult =
      result && typeof result.finalMessage === 'string' ? result.finalMessage.trim() : '';
    return fromResult || null;
  };
  const resolveRequestClarificationText = (tool: ToolExecutionRecord): string | null => {
    if (
      tool.isError === true ||
      tool.status === 'error' ||
      tool.toolExecutionContext?.status === 'error' ||
      tool.metadata?.status === 'error'
    )
      return null;
    const normalizedToolId = normalizeToolIdentifier(tool.toolId || tool.toolName || '');
    const action = resolveToolAction(tool).toLowerCase();
    if (normalizedToolId !== 'p1_system' || action !== 'request_clarification') {
      return null;
    }
    const rawArgs = tool.arguments as Record<string, unknown> | undefined;
    const candidates = [rawArgs?.summary, rawArgs?.text, rawArgs?.question];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        return candidate.trim();
      }
    }
    return null;
  };
  const shouldSkipReason = (tool: ToolExecutionRecord, reason: string): boolean => {
    const rawToolId =
      typeof tool.toolId === 'string'
        ? tool.toolId
        : typeof tool.toolName === 'string'
          ? tool.toolName
          : '';
    const normalizedToolId = normalizeToolIdentifier(rawToolId);
    const action = resolveToolAction(tool).toLowerCase();
    if (normalizedToolId === 'p1_system' && action === 'respond_to_user') {
      return true;
    }
    if (
      isSystemMetadataUpdateTool(
        rawToolId,
        (tool.arguments as Record<string, unknown> | undefined) ?? null,
        (tool.metadata as Record<string, unknown> | undefined) ?? null
      )
    ) {
      return true;
    }
    return reason.trim().toLowerCase() === 'wrapping up';
  };
  const resolveFallbackToolMessage = (
    tools: ToolExecutionRecord[]
  ): { text: string; isReasoning: boolean } | null => {
    if (!tools.length) return null;
    const sortedTools = prioritizeFallbackTools(
      tools.filter(tool => !isComposerDeliveryExecution(tool)).sort(compareToolsByTimelineDesc)
    );
    for (const tool of sortedTools) {
      const speakText = resolveSpeakText(tool);
      if (speakText) {
        return { text: speakText, isReasoning: false };
      }
      const respondToUserText = resolveRespondToUserText(tool);
      if (respondToUserText) {
        return { text: respondToUserText, isReasoning: false };
      }
      const requestClarificationText = resolveRequestClarificationText(tool);
      if (requestClarificationText) {
        return { text: requestClarificationText, isReasoning: false };
      }
    }
    const reasonTools = sortedTools.filter(tool => {
      const rawToolId =
        typeof tool.toolId === 'string'
          ? tool.toolId
          : typeof tool.toolName === 'string'
            ? tool.toolName
            : '';
      return !isSystemMetadataUpdateTool(
        rawToolId,
        (tool.arguments as Record<string, unknown> | undefined) ?? null,
        (tool.metadata as Record<string, unknown> | undefined) ?? null
      );
    });
    for (const tool of reasonTools) {
      const reason = resolveToolReason(tool);
      if (reason && !shouldSkipReason(tool, reason)) {
        return { text: formatToolReasonText(reason) ?? reason, isReasoning: true };
      }
    }
    // Last resort: use tool display name as fallback
    const latestTool = reasonTools[0];
    if (latestTool) {
      const presentation = resolveToolPresentationModel({ execution: latestTool });
      if (presentation.label) {
        const label = presentation.label;
        return { text: formatToolReasonText(label) ?? label, isReasoning: true };
      }
    }
    return null;
  };
  const resolveFallbackToolReason = (
    message: SessionConversation['messages'][number]
  ): { text: string; isReasoning: boolean } | null => {
    const tools = Array.isArray((message as AssistantChainMessage).tools)
      ? ((message as AssistantChainMessage).tools as ToolExecutionRecord[])
      : [];
    return resolveFallbackToolMessage(tools);
  };
  const resolveFallbackToolThought = (
    toolExecutions: ToolExecutionRecord[]
  ): { text: string; isReasoning: boolean } | null => {
    if (!toolExecutions.length) {
      return null;
    }
    const fallback = resolveFallbackToolMessage(toolExecutions);
    if (fallback) {
      return fallback;
    }
    const sortedTools = prioritizeFallbackTools(
      [...toolExecutions].sort(compareToolsByTimelineDesc)
    );
    const primaryTool = sortedTools[0];
    if (!primaryTool) {
      return null;
    }
    const presentation = resolveToolPresentationModel({ execution: primaryTool });
    const label = presentation.label || 'tool';
    return {
      text: formatToolReasonText(`Executing ${label}`) ?? `Executing ${label}`,
      isReasoning: true,
    };
  };

  // Helper to check if two assistant messages have substantially overlapping content
  const hasOverlappingContent = (existingText: string, newText: string): boolean => {
    const existing = existingText.replace(/\s+/g, ' ').trim();
    const incoming = newText.replace(/\s+/g, ' ').trim();
    if (!existing || !incoming) return false;
    if (existing === incoming) return true;
    const shorter = existing.length <= incoming.length ? existing : incoming;
    const longer = existing.length > incoming.length ? existing : incoming;
    if (shorter.length < 24) return false;
    return longer.startsWith(shorter);
  };

  // Track assistant message content for deduplication
  const seenUserMessageIds = new Set<string>();
  const seenAssistantOutputs = new Set<string>();
  const representedCompletedTodoIds = new Set<string>();
  const todoCompletionTimes = new Map<string, number>();
  for (const todo of options?.todos ?? []) {
    const timestamp = toTimestampValue(todo.completedAt);
    if (timestamp !== null) todoCompletionTimes.set(todo.id, timestamp);
  }
  const completedTodoProofItemsById = new Map(
    (session.toolExecutions ?? []).flatMap(tool => {
      const item = resolveCompletedTodoProofItem(tool);
      return item ? [[item.id, item] as const] : [];
    })
  );

  const normalizePersistedCompletedTodoMessage = (message: SessionMessage): SessionMessage => {
    const metadata =
      message.metadata && typeof message.metadata === 'object'
        ? (message.metadata as Record<string, unknown>)
        : null;
    const todoId = typeof metadata?.todoId === 'string' ? metadata.todoId.trim() : '';
    if (!metadata || getChatCardKind(message) !== 'todo-completion' || !todoId) {
      return message;
    }

    const attachment = message.attachments?.find(candidate => {
      const mimeType = candidate.mimeType?.toLowerCase() ?? '';
      return (
        candidate.renderAs === 'image' ||
        candidate.renderAs === 'video' ||
        candidate.renderAs === 'audio' ||
        mimeType.startsWith('image/') ||
        mimeType.startsWith('video/') ||
        mimeType.startsWith('audio/')
      );
    });
    const attachmentAssetPath =
      attachment?.sessionAssetUri || attachment?.url || attachment?.localUri || undefined;
    const attachmentPreviewPath =
      attachment?.previewSessionAssetUri ||
      attachment?.previewUrl ||
      attachment?.previewPath ||
      (attachment?.mimeType?.toLowerCase().startsWith('image/')
        ? attachmentAssetPath
        : undefined) ||
      undefined;
    const firstLine = resolveContentText(message.content).split('\n')[0]?.trim() ?? '';
    const persistedBaseItem = resolveCompletedTodoProofItemsFromMetadata(
      metadata ?? undefined
    )[0] ??
      completedTodoProofItemsById.get(todoId) ?? {
        id: todoId,
        content:
          (typeof metadata.todoContent === 'string' ? metadata.todoContent.trim() : '') ||
          firstLine.replace(/^✅\s*/u, '').trim() ||
          'Completed todo',
        ...(attachmentAssetPath || attachmentPreviewPath
          ? {
              proofAssetPath: attachmentAssetPath || attachmentPreviewPath,
              ...(attachmentPreviewPath ? { proofImagePath: attachmentPreviewPath } : {}),
              ...(attachment?.mimeType ? { proofMimeType: attachment.mimeType } : {}),
            }
          : {}),
      };
    const completionSummary =
      typeof metadata.completionSummary === 'string'
        ? metadata.completionSummary.trim()
        : resolveContentText(message.content).split('\n').slice(1).join('\n').trim();
    const canonicalProofItem = completedTodoProofItemsById.get(todoId) ??
      (options?.todos ?? []).map(resolveCompletedTodoProofItemFromTodo).find(item => item?.id === todoId);
    const persistedItem = {
      ...canonicalProofItem,
      ...persistedBaseItem,
      ...(canonicalProofItem?.proofExecutionId && !persistedBaseItem.proofExecutionId
        ? { proofExecutionId: canonicalProofItem.proofExecutionId } : {}),
      ...(completionSummary ? { completionSummary } : {}),
    };
    const retainedAttachments = message.attachments?.filter(candidate => candidate !== attachment);

    return {
      ...message,
      content: '',
      messageType: 'message',
      metadata: {
        ...metadata,
        completedTodoProofItems: [persistedItem],
      },
      ...(retainedAttachments?.length ? { attachments: retainedAttachments } : { attachments: [] }),
    };
  };

  // Process messages
  if (sourceMessages.length > 0) {
    let hasSeenDisplayUserMessage = false;
    let previousMessageTimestamp = Number.NEGATIVE_INFINITY;
    sourceMessages.forEach(message => {
      if (
        message.role === 'system' &&
        message.metadata?.source !== 'task_lifecycle' &&
        message.metadata?.source !== 'task_message' &&
        !isBackgroundChatFailure(message)
      ) return;
      if (hidePrewarmAssistant && message.role !== 'user') return;

      let displayMessage = normalizePersistedCompletedTodoMessage(message);
      if (typeof message.content === 'string') {
        const { text, stripped } = stripPrependedSystemPrompt(message.content);
        const sanitized = displayMessage.role === 'user' ? text : stripTruncationNotice(text);
        const displayUserRequest =
          displayMessage.role === 'user' ? resolveDisplayUserRequestText(sanitized) : '';
        // Older question records appended the last stream as a separate paragraph.
        const nextContent = message.role === 'assistant' && message.metadata?.source === 'native_user_input'
          ? sanitized.replace(/\n\n\[Open and take over\]\(\/session-resources\/[^\s)]+\)\s*$/, '')
          : displayUserRequest || sanitized;
        if (stripped || nextContent !== message.content) {
          displayMessage = { ...displayMessage, content: nextContent };
        }
      }
      // A reopened page may start mid-turn with the user message on an older page.
      if (displayMessage.role === 'assistant' && !includeHiddenMessages &&
          hasVisibleUserMessage && !hasSeenDisplayUserMessage && !hasOlderMessages) {
        return;
      }
      let messageText = resolveContentText(displayMessage.content).trim();
      if (displayMessage.role === 'user') {
        hasSeenDisplayUserMessage = true;
        const clientMessageId = userClientId(
          displayMessage.clientMessageId, displayMessage.metadata?.clientMessageId
        );
        const explicitMessageId =
          typeof (displayMessage as { id?: string }).id === 'string'
            ? ((displayMessage as { id?: string }).id ?? '').trim()
            : '';
        const stableMessageId = clientMessageId
          ? `client:${clientMessageId}`
          : explicitMessageId
            ? `id:${explicitMessageId}`
            : '';
        if (stableMessageId && seenUserMessageIds.has(stableMessageId)) {
          return;
        }
        if (stableMessageId) {
          seenUserMessageIds.add(stableMessageId);
        }
        // Repeated answers in distinct user turns are separate messages.
      }
      if (displayMessage.role === 'assistant' && messageText.length === 0) {
        const fallbackMessage = resolveFallbackToolReason(displayMessage);
        if (fallbackMessage) {
          displayMessage = {
            ...displayMessage,
            content: fallbackMessage.text,
            messageType: fallbackMessage.isReasoning ? 'thought' : displayMessage.messageType,
            metadata: fallbackMessage.isReasoning
              ? {
                  ...(displayMessage.metadata ?? {}),
                  isReasoning: true,
                }
              : displayMessage.metadata,
          };
          messageText = resolveContentText(displayMessage.content).trim();
        }
      }

      // A completed native turn can end with empty text after a speech/tool reply.
      // Keep streaming placeholders and entries with attachments or tool activity.
      const isTodoCompletion = getChatCardKind(displayMessage) === 'todo-completion';
      if (displayMessage.role === 'assistant' && displayMessage.finalized === true &&
          !isTodoCompletion &&
          typeof displayMessage.content === 'string' && messageText.length === 0 &&
          !displayMessage.attachments?.length &&
          !((displayMessage as AssistantChainMessage).tools?.length)) {
        return;
      }

      if (displayMessage.role === 'assistant' && messageText.length > 0) {
        const attachedTools = Array.isArray((displayMessage as AssistantChainMessage).tools)
          ? ((displayMessage as AssistantChainMessage).tools as ToolExecutionRecord[])
          : [];
        const representedSpeakTool = attachedTools.find(tool => {
          const speakText = resolveSpeakText(tool);
          return Boolean(speakText && speakText.trim() === messageText.trim());
        });
        if (representedSpeakTool) {
          const proofAttachments = resolveSpeakProofAttachments(representedSpeakTool);
          const hasExistingAttachments =
            Array.isArray(displayMessage.attachments) && displayMessage.attachments.length > 0;
          displayMessage = {
            ...displayMessage,
            messageType: 'message',
            metadata: {
              ...(displayMessage.metadata ?? {}),
              fromSpeakTool: true,
              messageType: 'message',
            },
            ...(proofAttachments && proofAttachments.length > 0 && !hasExistingAttachments
              ? { attachments: proofAttachments }
              : {}),
          };
        }
      }

      const rawTimestamp = new Date(message.timestamp);
      // Persisted speech/final projections can contain the same output twice. Scope
      // identity to its original timestamp and reset at each user turn, so repeated
      // answers to later requests remain visible.
      if (displayMessage.role === 'user') seenAssistantOutputs.clear();
      if (
        isAssistantFinalMessage(displayMessage) &&
        messageText &&
        Number.isFinite(rawTimestamp.getTime())
      ) {
        const outputKey = JSON.stringify([
          rawTimestamp.getTime(),
          getMessageAuthor(displayMessage)?.id,
          messageText,
        ]);
        if (seenAssistantOutputs.has(outputKey) && !displayMessage.attachments?.length) return;
        seenAssistantOutputs.add(outputKey);
      }
      const rawTimestampMs = rawTimestamp.getTime();
      // Persisted timeline order is canonical. Provider clocks and delayed flushes can move an
      // event timestamp backwards, but that must never reorder a later assistant event ahead of
      // the user event it answers.
      const rawTodoId = isTodoCompletion ? displayMessage.metadata?.todoId : undefined;
      const todoId = typeof rawTodoId === 'string' ? rawTodoId.trim() : '';
      if (todoId && representedCompletedTodoIds.has(todoId)) return;
      const completedAt = todoId ? todoCompletionTimes.get(todoId) : undefined;
      if (isTodoCompletion && completedAt === undefined && !Number.isFinite(rawTimestampMs)) return;
      const timelineTimestamp = isTodoCompletion
        ? new Date(completedAt ?? rawTimestampMs)
        : Number.isFinite(rawTimestampMs) && rawTimestampMs > previousMessageTimestamp
          ? rawTimestamp
          : new Date(Number.isFinite(previousMessageTimestamp) ? previousMessageTimestamp + 1 : Date.now());
      if (!isTodoCompletion) previousMessageTimestamp = timelineTimestamp.getTime();
      items.push({
        type: 'message',
        timestamp: timelineTimestamp,
        data: displayMessage,
      });
      if (todoId) representedCompletedTodoIds.add(todoId);
    });
  }

  const assistantFinalMessages = sourceMessages
    .filter(isAssistantFinalMessage)
    .filter(message => {
      const metadata =
        message.metadata && typeof message.metadata === 'object'
          ? (message.metadata as Record<string, unknown>)
          : undefined;
      return metadata?.fromTodoCompletedTool !== true && metadata?.source !== 'todo_completed';
    })
    .map(message => {
      return {
        text: resolveContentText(message.content).trim(),
        timestamp: toTimestampValue(message.timestamp),
      };
    })
    .filter(
      (
        message
      ): message is {
        text: string;
        timestamp: number;
      } => Boolean(message.text) && message.timestamp !== null
    );
  const attachedFinalizationToolKeys = new Set<string>();
  items.forEach(item => {
    if (item.type !== 'message' || !Array.isArray(item.data?.tools)) {
      return;
    }
    (item.data.tools as ToolExecutionRecord[]).forEach((tool, toolIndex) => {
      attachedFinalizationToolKeys.add(
        resolveToolExecutionKey(tool, `finalization-attached-${toolIndex}`)
      );
    });
  });
  const userMessageTimestamps = sourceMessages
    .filter(message => message.role === 'user')
    .map(message => toTimestampValue(message.timestamp))
    .filter((timestamp): timestamp is number => timestamp !== null)
    .sort((a, b) => a - b);
  const findMessageWindow = (timestamp: number): { startMs: number; endMs: number } => {
    if (userMessageTimestamps.length === 0) {
      return { startMs: Number.NEGATIVE_INFINITY, endMs: Number.POSITIVE_INFINITY };
    }
    let startMs = Number.NEGATIVE_INFINITY;
    let endMs = Number.POSITIVE_INFINITY;
    for (let i = 0; i < userMessageTimestamps.length; i += 1) {
      const userTimestamp = userMessageTimestamps[i];
      if (timestamp >= userTimestamp) {
        startMs = userTimestamp;
        endMs = userMessageTimestamps[i + 1] ?? Number.POSITIVE_INFINITY;
      } else {
        endMs = userTimestamp;
        break;
      }
    }
    return { startMs, endMs };
  };
  const hasMatchingAssistantFinalMessage = (toolTimestamp: number, text: string): boolean => {
    const effectiveTimestamp =
      Number.isFinite(toolTimestamp) && toolTimestamp > 0
        ? toolTimestamp
        : Number.POSITIVE_INFINITY;
    const { startMs, endMs } = findMessageWindow(effectiveTimestamp);
    return assistantFinalMessages.some(
      message =>
        message.timestamp > startMs &&
        message.timestamp < endMs &&
        message.text.trim() === text.trim()
    );
  };
  const hasOverlappingAssistantFinalMessage = (toolTimestamp: number, text: string): boolean => {
    const effectiveTimestamp =
      Number.isFinite(toolTimestamp) && toolTimestamp > 0
        ? toolTimestamp
        : Number.POSITIVE_INFINITY;
    const { startMs, endMs } = findMessageWindow(effectiveTimestamp);
    return assistantFinalMessages.some(
      message =>
        message.timestamp > startMs &&
        message.timestamp < endMs &&
        hasOverlappingContent(message.text, text)
    );
  };
  if (agentTools.length) {
    const persistedSpeechExecutionIds = new Set(
      sourceMessages.flatMap(message => {
        const metadata = message.metadata as Record<string, unknown> | undefined;
        if (message.role !== 'assistant') return [];
        const origins = [metadata?.toolExecutionId,
          ...(Array.isArray(metadata?.speechToolExecutionIds) ? metadata.speechToolExecutionIds : [])];
        return origins.flatMap(id => typeof id === 'string' && id.trim() ? [id.trim()] : []);
      })
    );
    const assistantTextTools = filterExecuteToolsChildExecutions(agentTools);
    const filteredAssistantTextTools = hidePrewarmGreeting
      ? assistantTextTools.filter(tool => !shouldSuppressPrewarmTool(tool))
      : assistantTextTools;
    filteredAssistantTextTools.forEach((tool, toolIndex) => {
      const speakText = resolveSpeakText(tool);
      const requestClarificationText = resolveRequestClarificationText(tool);
      const messageText = speakText || requestClarificationText;
      if (!messageText) {
        return;
      }
      const synthesizedToolKey = resolveToolExecutionKey(tool, `terminal-synthesized-${toolIndex}`);
      if (speakText && persistedSpeechExecutionIds.has(synthesizedToolKey)) return;
      if (attachedFinalizationToolKeys.has(synthesizedToolKey)) {
        // A speak execution attached to a reasoning entry still needs its own visible timeline
        // card. Only suppress it when that attached entry already represents the spoken text.
        const attachedToolAlreadyRepresented =
          Boolean(speakText) &&
          items.some(item => {
            if (item.type !== 'message' || item.data?.role !== 'assistant') {
              return false;
            }
            const metadata =
              item.data.metadata && typeof item.data.metadata === 'object'
                ? (item.data.metadata as Record<string, unknown>)
                : null;
            if (metadata?.fromSpeakTool !== true || !Array.isArray(item.data.tools)) {
              return false;
            }
            return (item.data.tools as ToolExecutionRecord[]).some(
              (attachedTool, attachedIndex) =>
                synthesizedToolKey ===
                resolveToolExecutionKey(attachedTool, `represented-speak-${attachedIndex}`)
            );
          });
        if (!speakText || attachedToolAlreadyRepresented) {
          return;
        }
      }
      const toolTimestamp = resolveToolTimestamp(tool);
      if (
        !includeHiddenMessages &&
        (firstUserMessageTimestamp === null ||
          (Number.isFinite(toolTimestamp) && toolTimestamp < firstUserMessageTimestamp))
      ) {
        return;
      }
      if (hasMatchingAssistantFinalMessage(toolTimestamp, messageText)) {
        return;
      }
      if (hasOverlappingAssistantFinalMessage(toolTimestamp, messageText)) {
        return;
      }
      const messageTimestamp = toolTimestamp
        ? new Date(toolTimestamp)
        : new Date(session.lastActivity);
      const assistantMessage = {
        role: 'assistant' as const,
        content: messageText,
        timestamp: messageTimestamp,
        messageType: 'message' as const,
        metadata: {
          ...(tool.metadata ?? {}),
          ...(speakText ? { fromSpeakTool: true } : {}),

          ...(requestClarificationText ? { fromRequestClarificationTool: true } : {}),
        },
        ...(speakText ? { attachments: resolveSpeakProofAttachments(tool) } : {}),
      };
      items.push({
        type: 'message',
        timestamp: messageTimestamp,
        data: assistantMessage,
      });
    });

    const completedTodoTools = filteredAssistantTextTools.filter(tool => {
      const proofItem = resolveCompletedTodoProofItem(tool);
      return proofItem !== null;
    });
    if (completedTodoTools.length > 0) {
      // Todo completions are timeline events, not final-response decorations. Remove legacy
      // attachments before creating one standalone card at each tool's completion timestamp.
      for (let itemIndex = items.length - 1; itemIndex >= 0; itemIndex -= 1) {
        const item = items[itemIndex];
        if (item?.type !== 'message' || item.data?.role !== 'assistant' ||
            getChatCardKind(item.data) === 'todo-completion') {
          continue;
        }
        const attachedTools = Array.isArray(item.data.tools)
          ? (item.data.tools as ToolExecutionRecord[])
          : [];
        const retainedTools = attachedTools.filter(
          attachedTool => resolveCompletedTodoProofItem(attachedTool) === null
        );
        const metadata =
          item.data.metadata && typeof item.data.metadata === 'object'
            ? { ...(item.data.metadata as Record<string, unknown>) }
            : undefined;
        if (metadata) {
          delete metadata.completedTodoProofItems;
        }
        if (retainedTools.length !== attachedTools.length || metadata) {
          item.data = {
            ...item.data,
            ...(metadata ? { metadata } : {}),
            ...(retainedTools.length > 0 ? { tools: retainedTools } : { tools: undefined }),
          };
        }
        if (
          attachedTools.length > 0 &&
          retainedTools.length === 0 &&
          !resolveContentText(item.data.content).trim() &&
          !isAssistantThoughtMessage(item.data as SessionMessage)
        ) {
          items.splice(itemIndex, 1);
        }
      }

      completedTodoTools.forEach(tool => {
        const proofItem = resolveCompletedTodoProofItem(tool);
        if (!proofItem || representedCompletedTodoIds.has(proofItem.id)) {
          return;
        }
        const completionTimestamp = todoCompletionTimes.get(proofItem.id) ?? resolveTodoCompletionTimestamp(tool);
        if (
          !Number.isFinite(completionTimestamp) || completionTimestamp < loadedHistoryStart ||
          shouldSuppressPrewarmTool(tool)
        ) {
          return;
        }
        const messageTimestamp = new Date(completionTimestamp);
        items.push({
          type: 'message',
          timestamp: messageTimestamp,
          data: {
            id: `todo-completed:${proofItem.id}`,
            role: 'assistant',
            content: '',
            timestamp: messageTimestamp,
            messageType: 'message',
            metadata: {
              ...(tool.metadata ?? {}),
              fromTodoCompletedTool: true,
              todoId: proofItem.id,
              completedTodoProofItems: [proofItem],
            },
          },
        });
        representedCompletedTodoIds.add(proofItem.id);
      });
    }
  }

  // The todo file is the durable source of truth. Tool executions are intentionally bounded and
  // can be absent after refresh, so rebuild missing completion cards directly from completed
  // todo records. Existing persisted/tool cards win to keep exactly one card per todo.
  for (const item of items) {
    if (item.type !== 'message') continue;
    const metadata =
      item.data?.metadata && typeof item.data.metadata === 'object'
        ? (item.data.metadata as Record<string, unknown>)
        : undefined;
    const proofItems = Array.isArray(metadata?.completedTodoProofItems)
      ? metadata.completedTodoProofItems
      : [];
    for (const proofItem of proofItems) {
      if (!proofItem || typeof proofItem !== 'object') continue;
      const id = (proofItem as Record<string, unknown>).id;
      if (typeof id === 'string' && id.trim()) representedCompletedTodoIds.add(id.trim());
    }
  }
  for (const todo of options?.todos ?? []) {
    const proofItem = resolveCompletedTodoProofItemFromTodo(todo);
    if (!proofItem || representedCompletedTodoIds.has(proofItem.id)) continue;
    const timestampValue = todoCompletionTimes.get(proofItem.id) ??
      toTimestampValue(todo.updatedAt) ?? toTimestampValue(todo.createdAt);
    if (timestampValue === null || timestampValue < loadedHistoryStart || hidePrewarmAssistant) continue;
    const messageTimestamp = new Date(timestampValue);
    items.push({
      type: 'message',
      timestamp: messageTimestamp,
      data: {
        id: `todo-completed:${proofItem.id}`,
        role: 'assistant',
        content: '',
        timestamp: messageTimestamp,
        messageType: 'message',
        metadata: {
          source: 'todo_completed',
          fromTodoCompletedTool: true,
          todoId: proofItem.id,
          completedTodoProofItems: [proofItem],
        },
      },
    });
    representedCompletedTodoIds.add(proofItem.id);
  }

  let hasAssistantMessage = items.some(
    item => item.type === 'message' && item.data?.role === 'assistant'
  );
  const visibleTools = filterExecuteToolsChildExecutions(
    agentTools.filter(tool => !isComposerDeliveryExecution(tool))
  );
  // Greeting suppression applies to assistant greeting text, not the audited
  // action history. SDK/native actions may legitimately precede the first user
  // message and must remain inspectable when this chat is opened directly.
  const filteredTools = visibleTools;
  const actionableTools = filteredTools.filter(isActionableTimelineTool);
  const userItems = items
    .filter(
      item =>
        item.type === 'message' && item.data?.role === 'user' && item.timestamp instanceof Date
    )
    .map(item => item as TextChatTimelineItem);
  const sortedUserItems = [...userItems].sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
  );
  const attachedToolKeys = new Set<string>();
  items.forEach(item => {
    if (item.type !== 'message' || !Array.isArray(item.data?.tools)) {
      return;
    }
    (item.data.tools as ToolExecutionRecord[]).forEach((tool, toolIndex) => {
      attachedToolKeys.add(resolveToolExecutionKey(tool, `attached-${toolIndex}`));
    });
  });
  const detachedTools = actionableTools.filter(
    (tool, toolIndex) =>
      !attachedToolKeys.has(resolveToolExecutionKey(tool, `detached-${toolIndex}`))
  );
  const firstUserMs = sortedUserItems[0]?.timestamp.getTime();
  const toolsBeforeFirstUser = firstUserMs === undefined
    ? (hasOlderMessages ? detachedTools : [])
    : detachedTools.filter(tool => resolveToolTimestamp(tool) < firstUserMs);
  if (toolsBeforeFirstUser.length > 0) {
    const fallbackThought = resolveFallbackToolThought(toolsBeforeFirstUser);
    const timestamp = new Date(Math.max(...toolsBeforeFirstUser.map(resolveToolTimestamp)));
    items.push({
      type: 'message',
      timestamp,
      data: {
        role: 'assistant',
        content: fallbackThought?.text ?? '',
        timestamp,
        messageType: 'thought',
        metadata: { isReasoning: true },
        tools: toolsBeforeFirstUser,
      },
    });
    hasAssistantMessage = true;
  }
  if (detachedTools.length > 0 && sortedUserItems.length > 0) {
    const sortedTools = [...detachedTools].sort(compareToolsByTimelineAsc);
    let toolCursor = 0;
    let lastAssistantMs = Number.NEGATIVE_INFINITY;
    let addedSynthetic = false;
    sortedUserItems.forEach((userItem, userIndex) => {
      const startMs = userItem.timestamp.getTime();
      const endMs =
        userIndex + 1 < sortedUserItems.length
          ? sortedUserItems[userIndex + 1].timestamp.getTime()
          : Number.POSITIVE_INFINITY;
      const bucketTools: ToolExecutionRecord[] = [];
      while (toolCursor < sortedTools.length) {
        const tool = sortedTools[toolCursor];
        const toolTime = resolveToolTimestamp(tool);
        if (toolTime < startMs) {
          toolCursor += 1;
          continue;
        }
        if (toolTime >= endMs) {
          break;
        }
        bucketTools.push(tool);
        toolCursor += 1;
      }
      if (bucketTools.length === 0) {
        return;
      }
      const lastFinalMs = items.reduce((latest, item) => {
        if (
          item.type !== 'message' ||
          item.data?.role !== 'assistant' ||
          !isAgentOutputCard(getChatCardKind(item.data))
        ) {
          return latest;
        }
        const messageMs = item.timestamp instanceof Date ? item.timestamp.getTime() : 0;
        if (messageMs <= startMs || messageMs >= endMs) {
          return latest;
        }
        return messageMs > latest ? messageMs : latest;
      }, Number.NEGATIVE_INFINITY);
      const toolsBeforeFinal =
        lastFinalMs > startMs
          ? bucketTools.filter(tool => resolveToolTimestamp(tool) <= lastFinalMs)
          : bucketTools;
      const toolsAfterFinal =
        lastFinalMs > startMs
          ? bucketTools.filter(tool => resolveToolTimestamp(tool) > lastFinalMs)
          : [];
      const existingAssistantIndex = items.findIndex(item => {
        if (item.type !== 'message' || item.data?.role !== 'assistant' || isStandaloneActivityCard(item)) {
          return false;
        }
        const metadata =
          item.data.metadata && typeof item.data.metadata === 'object'
            ? (item.data.metadata as Record<string, unknown>)
            : null;
        if (
          metadata?.fromSpeakTool === true ||
          metadata?.fromRespondToUserTool === true ||
          metadata?.fromRequestClarificationTool === true
        ) {
          return false;
        }
        // Final responses are standalone cards. Tool activity in the same user turn belongs in
        // its own progress card so terminal/browser previews and pills never trail the answer.
        if (isAssistantFinalMessage(item.data as SessionMessage)) {
          return false;
        }
        const messageMs = item.timestamp instanceof Date ? item.timestamp.getTime() : 0;
        return messageMs > startMs && messageMs < endMs;
      });
      const attachToolsToExistingAssistant = (toolsToAttach: ToolExecutionRecord[]): boolean => {
        if (toolsToAttach.length === 0 || existingAssistantIndex < 0) {
          return false;
        }
        const existing = items[existingAssistantIndex]!;
        const existingMessage = existing.data as AssistantChainMessage;
        const existingTools = Array.isArray(existingMessage.tools)
          ? (existingMessage.tools as ToolExecutionRecord[])
          : [];
        const nextTools = [...existingTools, ...toolsToAttach];
        let nextMessage: AssistantChainMessage = { ...existingMessage, tools: nextTools };
        const existingText = resolveContentText(existingMessage.content).trim();
        if (!existingText) {
          const fallbackMessage = resolveFallbackToolMessage(nextTools);
          if (fallbackMessage) {
            nextMessage = {
              ...nextMessage,
              content: fallbackMessage.text,
              messageType: fallbackMessage.isReasoning ? 'thought' : 'message',
              metadata: fallbackMessage.isReasoning
                ? { ...(existingMessage.metadata ?? {}), isReasoning: true }
                : { ...(existingMessage.metadata ?? {}), messageType: 'message' },
            };
          }
        }
        items[existingAssistantIndex] = { ...existing, data: nextMessage };
        return true;
      };
      const appendSyntheticToolThought = (
        toolsToAttach: ToolExecutionRecord[],
        afterOutput = false
      ): boolean => {
        if (toolsToAttach.length === 0) {
          return false;
        }
        const fallbackThought = resolveFallbackToolThought(toolsToAttach);
        const maxToolTimestamp = toolsToAttach.reduce((latest, tool) => {
          const toolTime = resolveToolTimestamp(tool);
          return toolTime > latest ? toolTime : latest;
        }, startMs + 1);
        let messageMs = Math.max(startMs + 1, maxToolTimestamp, afterOutput ? lastFinalMs + 1 : 0);
        if (messageMs <= lastAssistantMs) {
          messageMs = lastAssistantMs + 1;
        }
        lastAssistantMs = messageMs;
        items.push({
          type: 'message',
          timestamp: new Date(messageMs),
          data: {
            role: 'assistant',
            content: fallbackThought?.text ?? '',
            timestamp: new Date(messageMs),
            messageType: fallbackThought?.isReasoning ? 'thought' : undefined,
            metadata: fallbackThought?.isReasoning ? { isReasoning: true } : undefined,
            tools: toolsToAttach,
          },
        });
        return true;
      };
      if (attachToolsToExistingAssistant(toolsBeforeFinal)) {
        addedSynthetic = true;
      } else if (appendSyntheticToolThought(toolsBeforeFinal)) {
        addedSynthetic = true;
      }
      if (appendSyntheticToolThought(toolsAfterFinal, true)) {
        addedSynthetic = true;
      }
    });
    if (addedSynthetic) {
      hasAssistantMessage = true;
    }
  }
  const lastUserTimestamp =
    items.reduce<number | null>((latest, item) => {
      if (item.type !== 'message' || item.data?.role !== 'user') {
        return latest;
      }
      const ms = item.timestamp.getTime();
      return latest === null || ms > latest ? ms : latest;
    }, null) ?? null;
  const lastAssistantEntry =
    items.reduce<TextChatTimelineItem | null>((latest, item) => {
      if (item.type !== 'message' || item.data?.role !== 'assistant' || isStandaloneActivityCard(item)) {
        return latest;
      }
      if (!latest || item.timestamp.getTime() > latest.timestamp.getTime()) {
        return item;
      }
      return latest;
    }, null) ?? null;
  const lastAssistantTimestamp = lastAssistantEntry?.timestamp.getTime() ?? null;
  const pendingTools = actionableTools.filter(isToolExecutionInProgress);
  const pendingToolsAfterLastAssistant =
    lastAssistantTimestamp !== null
      ? pendingTools.filter(tool => resolveToolTimestamp(tool) > lastAssistantTimestamp)
      : pendingTools;
  const toolsAfterLastAssistant =
    lastAssistantTimestamp !== null
      ? actionableTools.filter(tool => resolveToolTimestamp(tool) > lastAssistantTimestamp)
      : actionableTools;
  const toolsAfterLastUser =
    lastUserTimestamp !== null
      ? actionableTools.filter(tool => resolveToolTimestamp(tool) > lastUserTimestamp)
      : actionableTools;
  const lastAssistantMessage = lastAssistantEntry?.data as
    | SessionConversation['messages'][number]
    | undefined;
  const lastAssistantIsFinal = isAssistantFinalMessage(lastAssistantMessage);
  const shouldAppendToolReasonAfterAssistant =
    toolsAfterLastAssistant.length > 0 && !lastAssistantIsFinal;
  const shouldShowPendingToolThought =
    pendingToolsAfterLastAssistant.length > 0 && !hidePrewarmAssistant && !lastAssistantIsFinal;
  const needsFollowUpAssistant =
    actionableTools.length > 0 &&
    !hidePrewarmAssistant &&
    lastUserTimestamp !== null &&
    (lastAssistantTimestamp === null || lastAssistantTimestamp < lastUserTimestamp) &&
    toolsAfterLastUser.length > 0;
  if (
    needsFollowUpAssistant ||
    shouldShowPendingToolThought ||
    shouldAppendToolReasonAfterAssistant ||
    (!hasAssistantMessage && actionableTools.length > 0)
  ) {
    const fallbackTools = shouldShowPendingToolThought
      ? pendingToolsAfterLastAssistant
      : shouldAppendToolReasonAfterAssistant
        ? toolsAfterLastAssistant
        : needsFollowUpAssistant
          ? toolsAfterLastUser
          : filteredTools;
    const fallbackThought = resolveFallbackToolThought(fallbackTools);
    if (fallbackThought) {
      const maxToolTimestamp = fallbackTools.reduce((latest, tool) => {
        const toolTime = resolveToolTimestamp(tool);
        return toolTime > latest ? toolTime : latest;
      }, 0);
      const baseTimestamp =
        maxToolTimestamp > 0 ? maxToolTimestamp : new Date(session.lastActivity).getTime();
      const anchorTimestamp =
        lastUserTimestamp !== null ? Math.max(baseTimestamp, lastUserTimestamp + 1) : baseTimestamp;
      const messageTimestamp = new Date(anchorTimestamp);
      items.push({
        type: 'message',
        timestamp: messageTimestamp,
        data: {
          role: 'assistant',
          content: fallbackThought.text,
          timestamp: messageTimestamp,
          messageType: fallbackThought.isReasoning ? 'thought' : undefined,
          metadata: fallbackThought.isReasoning ? { isReasoning: true } : undefined,
          tools: fallbackTools,
        },
      });
    }
  }
  const latestToolReasonThought =
    !hidePrewarmAssistant && !lastAssistantIsFinal && actionableTools.length > 0
      ? resolveFallbackToolThought(actionableTools)
      : null;
  if (latestToolReasonThought?.text) {
    const normalizedLatestThought = latestToolReasonThought.text.trim().toLowerCase();
    const hasVisibleMatchingThought = items.some(item => {
      if (item.type !== 'message' || item.data?.role !== 'assistant') {
        return false;
      }
      if (!isAssistantThoughtMessage(item.data as SessionConversation['messages'][number])) {
        return false;
      }
      return resolveContentText(item.data.content).trim().toLowerCase() === normalizedLatestThought;
    });
    if (!hasVisibleMatchingThought) {
      const maxToolTimestamp = actionableTools.reduce((latest, tool) => {
        const toolTime = resolveToolTimestamp(tool);
        return toolTime > latest ? toolTime : latest;
      }, 0);
      const baseTimestamp =
        maxToolTimestamp > 0 ? maxToolTimestamp : new Date(session.lastActivity).getTime();
      const messageTimestamp = new Date(baseTimestamp + 1);
      items.push({
        type: 'message',
        timestamp: messageTimestamp,
        data: {
          role: 'assistant',
          content: latestToolReasonThought.text,
          timestamp: messageTimestamp,
          messageType: latestToolReasonThought.isReasoning ? 'thought' : undefined,
          metadata: latestToolReasonThought.isReasoning ? { isReasoning: true } : undefined,
          tools: actionableTools,
        },
      });
    }
  }

  for (const tool of userTools) {
    const key = resolveToolExecutionKey(tool, 'user-tool');
    if (
      attachedToolKeys.has(key) ||
      tool.metadata?.userHidden === true ||
      tool.userHidden === true ||
      isToolExecutionHiddenFromPill(tool)
    ) continue;
    attachedToolKeys.add(key);
    const timestamp = new Date(resolveToolTimestamp(tool));
    items.push({
      type: 'message',
      timestamp,
      data: {
        id: `user-tool:${key}`,
        role: 'user',
        content: '',
        timestamp,
        metadata: { source: 'user_tool_execution', author: tool.metadata?.author },
        tools: [tool],
      },
    });
  }

  const resolveItemTimestamp = (item: TextChatTimelineItem): number => {
    const ms = item.timestamp instanceof Date ? item.timestamp.getTime() : 0;
    return Number.isFinite(ms) ? ms : 0;
  };

  const resolveTiePriority = (item: TextChatTimelineItem): number => {
    if (item.type !== 'message' || item.data?.role !== 'assistant') return 0;
    const metadata = item.data.metadata;
    return metadata?.source === 'todo_completed' || metadata?.fromTodoCompletedTool === true ? 1 : 2;
  };

  const orderedItems = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const timeDiff = resolveItemTimestamp(a.item) - resolveItemTimestamp(b.item);
      if (timeDiff !== 0) {
        return timeDiff;
      }
      const priority = resolveTiePriority(a.item);
      const priorityDiff = priority - resolveTiePriority(b.item);
      if (priorityDiff !== 0) return priorityDiff;
      if (priority === 1) {
        const leftId = String(a.item.data.metadata?.todoId ?? '').trim();
        const rightId = String(b.item.data.metadata?.todoId ?? '').trim();
        if (leftId !== rightId) return leftId < rightId ? -1 : 1;
      }
      return a.index - b.index;
    })
    .map(entry => entry.item);

  return orderedItems;
}

function isNativeInputQuestionMessage(item: TextChatTimelineItem, request: NativeUserInputRequest): boolean {
  const metadata = item.data?.metadata;
  return item.type === 'message' &&
    item.data.role === 'assistant' &&
    metadata?.source === 'native_user_input' &&
    metadata.nativeThreadId === request.threadId &&
    metadata.nativeTurnId === request.turnId &&
    metadata.nativeUserInputItemId === request.itemId;
}

export interface TextChatTimelineItem {
  type: 'message' | 'task-assignment' | 'task-reassignment' | 'task-message' | 'agent-hint';
  timestamp: Date;
  data: any;
}

const isTimelineUserPrompt = (item: TextChatTimelineItem): boolean =>
  item.type === 'message' &&
  item.data?.role === 'user' &&
  item.data.metadata?.source !== 'user_tool_execution';

/**
 * TextChatTimeline Props - Simplified with store-based data fetching.
 *
 * Data now read from stores:
 * - session: sessionConversationStore (fallback to sessionProp if provided)
 * - isSessionActive, wasSessionManuallyStopped: sessionStreamingStore
 * - agentName, agentShortDescription, examplePhrases: agentStore
 * - latestAssistantMessage: derived internally from session
 *
 * Props moved to useTextChatTimelineController hook:
 * - isStreaming (from useSessionStreamingStore)
 * - collapsedMessages (local UI state in hook)
 * Approval state and Review come directly from the owning ChatDialog, so a cleared
 * approval cannot fall back to an older voice or streaming snapshot.
 * - onToggleMessageCollapsed (handler in hook)
 */
interface TextChatTimelineProps {
  deviceId?: string | null;
  // Primary identifiers - component fetches data from stores
  sessionId: string;
  employeeId: string;
  /** Durable todo records used to restore completion proof cards after refresh. */
  todos?: SessionTodoItem[];

  // Optional session override (for cases where session is managed by parent)
  sessionProp?: SessionConversation | null;

  // Optional agent override (for remote chat where agent is not in store)
  agentOverride?: {
    id?: string;
    name?: string;
    shortDescription?: string;
    examplePhrases?: Array<string | { phrase: string; tags?: string[] }>;
  } | null;

  // Optional filtered example phrases (overrides agent.examplePhrases if provided)
  filteredExamplePhrases?: string[];

  // Formatting utility
  formatTimestamp?: (date: Date) => string;

  // Action callbacks
  onLiveStreamPreviewOpen?: (streamId: string, frameTimestamp?: number | null) => void;

  // Optional UI props
  streamingText?: string;
  isStreamingTextSyntheticFiller?: boolean;
  pendingToolApproval: SessionPausedAction | null;
  pendingNativeInput?: SessionPausedAction | null;
  approvingToolId: string | null;
  onReviewPendingApproval: () => void;
  /** The pending approval decided in place; replaces the Review banner when given. */
  pendingApprovalCard?: React.ReactNode;
  /** Task fallback for the same area that displays pending tool approvals. */
  taskActionCard?: ReactNode;
  taskReviewCard?: ReactNode;
  showTaskCompletionSummary?: boolean;
  showHiddenMessages?: boolean;
  conversationOnly?: boolean;
  userMessageSentCounter?: number;
  conversationLoading?: boolean;
  isRequestInFlight?: boolean;
  localUserMessagePending?: boolean;
  isChatActiveOverride?: boolean;
  hasOlderHistory?: boolean;
  onlyOlderTools?: boolean;
  loadingOlderHistory?: boolean;
  olderHistoryLoadFailed?: boolean;
  olderHistoryUnavailable?: string | null;
  olderHistoryReconnectingTo?: string | null;
  skippedHistoryHandoffIds?: readonly string[];
  olderHistoryVersion?: number;
  onSkipOlderHistory?: () => void;
  onLoadOlderHistory?: () => Promise<void> | void;
  onReadingHistoryChange?: (readingHistory: boolean) => void;

  // Optional callbacks and dialog state
  onExamplePhraseSelect?: (phrase: string) => void;
  showExampleChipsInEmptyState?: boolean;
  onToolDialogToggle?: (isOpen: boolean) => void;
  exampleCarouselVariant?: 'default' | 'compact';
  isDialogOpen?: boolean;
  onAssistantDialogOpen?: () => void;
  onOpenTodoDialog?: () => void;
  /** Hide prewarm greeting messages (e.g., smart summons). */
  hidePrewarmGreeting?: boolean;
  /** Force compact timeline spacing regardless of viewport breakpoints. */
  compactSizing?: boolean;
  /** Task schedule notice beside the pending approval notice at the end of chat. */
  taskTriggerBanner?: React.ReactNode;
  followUpSuggestionsRef?: React.Ref<HTMLDivElement>;
  followUpHelperText?: string;
  analyticsContext?: {
    chatSurface?: string;
    chatMode?: 'text' | 'voice';
    sessionId?: string | null;
    employeeId?: string | null;
  };
}

export type AssistantChainMessage = SessionConversation['messages'][number] & {
  tools?: ToolExecutionRecord[];
};

type AssistantChainDialogPayload = {
  messages: AssistantChainMessage[];
};

type AssistantMessageWithChain = AssistantChainMessage & {
  __assistantChain?: AssistantChainMessage[];
};

const cloneAssistantMessageForChain = (message: AssistantChainMessage): AssistantChainMessage => {
  const clonedTools = Array.isArray(message.tools)
    ? [...(message.tools as ToolExecutionRecord[])].filter((tool): tool is ToolExecutionRecord =>
        Boolean(tool)
      )
    : [];
  return {
    ...message,
    tools: clonedTools,
  };
};

export const buildAssistantMessageKey = (message: AssistantChainMessage): string => {
  const timestamp = toTimestampValue(message.timestamp) ?? 0;
  const explicitId =
    typeof (message as { id?: string }).id === 'string'
      ? ((message as { id?: string }).id as string)
      : '';
  const toolUseId = typeof message.toolUseId === 'string' ? message.toolUseId : '';
  const contentSignature =
    typeof message.content === 'string'
      ? message.content
      : (() => {
          try {
            return JSON.stringify(message.content ?? '');
          } catch {
            return String(message.content ?? '');
          }
        })();
  return `${toolUseId}::${explicitId}::${timestamp}::${contentSignature}`;
};

const cloneAssistantChainMessages = (chain: AssistantChainMessage[]): AssistantChainMessage[] =>
  chain.map(cloneAssistantMessageForChain);

export const buildAssistantDialogChain = (
  message: AssistantChainMessage
): AssistantChainMessage[] => {
  const chainSource = Array.isArray((message as AssistantMessageWithChain).__assistantChain)
    ? ((message as AssistantMessageWithChain).__assistantChain as AssistantChainMessage[])
    : [message];
  const normalized = chainSource.length > 0 ? chainSource : [message];
  const result = cloneAssistantChainMessages(normalized);

  // Debug logging removed to reduce noise in production builds

  return result;
};

const createToolKey = (tool: ToolExecutionRecord | null | undefined, fallback: string): string => {
  if (!tool) {
    return fallback;
  }
  if (typeof tool.id === 'string' && tool.id.trim().length > 0) {
    return `id:${tool.id.trim()}`;
  }
  return resolveToolExecutionKey(tool, fallback);
};

export const mergeTimelineToolExecutions = (
  previous: ToolExecutionRecord[],
  current: ToolExecutionRecord[]
): ToolExecutionRecord[] => {
  if (previous.length === 0) {
    return current;
  }
  if (current.length === 0) {
    return previous;
  }

  const currentByKey = new Map<string, ToolExecutionRecord>();
  current.forEach((tool, index) => {
    currentByKey.set(createToolKey(tool, `timeline-tool-${index}`), tool);
  });
  const seen = new Set<string>();
  const merged = previous.map((tool, index) => {
    const key = createToolKey(tool, `timeline-tool-${index}`);
    seen.add(key);
    const incoming = currentByKey.get(key);
    return incoming ? mergeTimelineToolExecutionRecord(tool, incoming) : tool;
  });
  current.forEach((tool, index) => {
    const key = createToolKey(tool, `timeline-tool-${index}`);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(tool);
    }
  });
  return merged;
};

// This cache only bridges short incremental-hydration gaps. It must not become a second,
// unbounded copy of every tool request, response, screenshot, and terminal payload in a chat.
export const TIMELINE_TOOL_CACHE_LIMIT = 80;
export const boundTimelineToolExecutions = (tools: ToolExecutionRecord[]): ToolExecutionRecord[] =>
  tools.length > TIMELINE_TOOL_CACHE_LIMIT
    ? tools.slice(tools.length - TIMELINE_TOOL_CACHE_LIMIT)
    : tools;

export const areAssistantChainsEqual = (
  previous: AssistantChainMessage[] | undefined,
  next: AssistantChainMessage[]
): boolean => {
  if (!previous) {
    return false;
  }
  if (previous.length !== next.length) {
    return false;
  }
  for (let i = 0; i < previous.length; i += 1) {
    if (buildAssistantMessageKey(previous[i]) !== buildAssistantMessageKey(next[i])) {
      return false;
    }
    const prevTools = Array.isArray(previous[i].tools)
      ? (previous[i].tools as ToolExecutionRecord[])
      : [];
    const nextTools = Array.isArray(next[i].tools) ? (next[i].tools as ToolExecutionRecord[]) : [];
    if (prevTools.length !== nextTools.length) {
      return false;
    }
    for (let j = 0; j < prevTools.length; j += 1) {
      if (
        createToolKey(prevTools[j], `${i}-${j}-prev`) !==
        createToolKey(nextTools[j], `${i}-${j}-next`)
      ) {
        return false;
      }
    }
  }
  return true;
};

const isSameAssistantMessage = (
  candidate: AssistantChainMessage | null,
  latest: AssistantChainMessage | null
): boolean => {
  if (!candidate || !latest) {
    return false;
  }
  if (candidate === latest) {
    return true;
  }
  if (getMessageAuthor(candidate)?.id !== getMessageAuthor(latest)?.id) return false;
  const candidateId = candidate.toolUseId || candidate.id;
  const latestId = latest.toolUseId || latest.id;
  if (candidateId && latestId) return candidateId === latestId;
  const candidateTs = toTimestampValue(candidate.timestamp);
  const latestTs = toTimestampValue(latest.timestamp);
  if (candidateTs !== null && latestTs !== null) {
    return candidateTs === latestTs;
  }
  if (typeof candidate.content === 'string' && typeof latest.content === 'string') {
    return candidate.content === latest.content;
  }
  return false;
};

export const collapseAssistantTimelineItems = (
  timelineItems: TextChatTimelineItem[],
  toolExecutions?: ToolExecutionRecord[],
  defaultAuthorId?: string
): TextChatTimelineItem[] => {
  if (!timelineItems || (timelineItems.length === 0 && !toolExecutions?.length)) {
    return timelineItems;
  }

  return groupChatCards(
    addTaskAssignmentEntries(timelineItems, toolExecutions ?? []),
    defaultAuthorId
  );
};

/** Compatibility export for callers: output cards never suppress reasoning cards. */
export const filterThoughtCardsHiddenByLaterFinal = (
  items: TextChatTimelineItem[]
): TextChatTimelineItem[] => items;

const EMPTY_TIMELINE_ITEMS: TextChatTimelineItem[] = [];
const EMPTY_TOOLS_CACHE_KEY: object = {};

type TimelineBuildOptions = {
  includeHiddenMessages?: boolean;
  hidePrewarmGreeting?: boolean;
  todos?: SessionTodoItem[];
  hasOlderHistory?: boolean;
};

type BuiltTimelineCacheEntry = {
  sessionId: string;
  toolExecutions: ToolExecutionRecord[] | undefined;
  contentFingerprint: string;
  todos: SessionTodoItem[] | undefined;
  includeHiddenMessages: boolean;
  hidePrewarmGreeting: boolean;
  hiddenUntilUserMessage: boolean;
  items: TextChatTimelineItem[];
};

type CollapsedTimelineCacheEntry = {
  fingerprint: string;
  items: TextChatTimelineItem[];
};

const fingerprintTimelineContent = (
  session: SessionConversation,
  options?: TimelineBuildOptions
): string => {
  const messages = session.messages ?? [];
  const tools = session.toolExecutions ?? [];
  // Sparse reconciliation can enrich any existing message, including with equal-length text.
  // Lengths and a four-message tail cannot identify that change and can replay stale cards.
  const messageFingerprint = JSON.stringify(
    messages.map(message => [
      message.id,
      message.clientMessageId,
      message.role,
      message.messageType,
      getChatCardKind(message),
      message.content,
      message.timestamp,
      message.status,
      message.hidden,
      message.metadata?.author,
      message.metadata?.source,
      message.metadata?.sourceDetail,
      message.metadata?.completionProofFollowUp,
      message.metadata?.todoId,
      message.metadata?.completedTodoProofItems,
      message.metadata?.timelineSequence,
      message.metadata?.model,
      message.metadata?.chatModel,
      message.metadata?.reasoningEffort,
      message.metadata?.reasoning_effort,
    ])
  );
  return [
    messages.length,
    messageFingerprint,
    tools.length,
    tools.map(fingerprintToolRecord).join(','),
    options?.todos?.length ?? 0,
    session.sessionContext?.hasOlderMessages === true ? '1' : '0',
    options?.hasOlderHistory === true ? '1' : '0',
  ].join('|');
};

const fingerprintToolList = (tools?: ToolExecutionRecord[]): string =>
  (tools ?? []).map(fingerprintToolRecord).join(',');

let builtTimelineCache = new WeakMap<object, BuiltTimelineCacheEntry>();
let collapsedTimelineCache = new WeakMap<
  TextChatTimelineItem[],
  WeakMap<object, CollapsedTimelineCacheEntry>
>();

const resolveBuiltTimelineCacheKey = (session: SessionConversation): object | null => {
  if (Array.isArray(session.messages)) {
    return session.messages;
  }
  if (Array.isArray(session.toolExecutions)) {
    return session.toolExecutions;
  }
  return null;
};

export const resetTimelineMemoCacheForTests = (): void => {
  builtTimelineCache = new WeakMap();
  collapsedTimelineCache = new WeakMap();
};

export function getMemoizedBuiltTimelineItems(
  session: SessionConversation | null,
  options?: TimelineBuildOptions
): TextChatTimelineItem[] {
  if (!session) {
    return EMPTY_TIMELINE_ITEMS;
  }
  const includeHiddenMessages = options?.includeHiddenMessages === true;
  const hidePrewarmGreeting = options?.hidePrewarmGreeting === true;
  const todos = options?.todos;
  const cacheKey = resolveBuiltTimelineCacheKey(session);
  const existing = cacheKey ? builtTimelineCache.get(cacheKey) : undefined;
  const contentFingerprint = fingerprintTimelineContent(session, options);
  if (
    existing &&
    existing.sessionId === session.id &&
    existing.toolExecutions === session.toolExecutions &&
    existing.contentFingerprint === contentFingerprint &&
    existing.todos === todos &&
    existing.includeHiddenMessages === includeHiddenMessages &&
    existing.hidePrewarmGreeting === hidePrewarmGreeting &&
    existing.hiddenUntilUserMessage === (session.sessionContext?.hiddenUntilUserMessage === true)
  ) {
    return existing.items;
  }
  const items = buildTimelineItems(session, options);
  if (cacheKey) {
    builtTimelineCache.set(cacheKey, {
      sessionId: session.id,
      toolExecutions: session.toolExecutions,
      contentFingerprint,
      todos,
      includeHiddenMessages,
      hidePrewarmGreeting,
      hiddenUntilUserMessage: session.sessionContext?.hiddenUntilUserMessage === true,
      items,
    });
  }
  return items;
}

export function getMemoizedCollapsedTimelineItems(
  items: TextChatTimelineItem[],
  toolExecutions?: ToolExecutionRecord[],
  defaultAuthorId?: string
): TextChatTimelineItem[] {
  if (!items.length) {
    return items;
  }
  const toolsKey: object = toolExecutions ?? EMPTY_TOOLS_CACHE_KEY;
  const fingerprint = JSON.stringify([defaultAuthorId, fingerprintToolList(toolExecutions)]);
  const existingByTools = collapsedTimelineCache.get(items);
  const cached = existingByTools?.get(toolsKey);
  if (cached && cached.fingerprint === fingerprint) {
    return cached.items;
  }
  const collapsed = collapseAssistantTimelineItems(items, toolExecutions, defaultAuthorId);
  const nextByTools = existingByTools ?? new WeakMap<object, CollapsedTimelineCacheEntry>();
  nextByTools.set(toolsKey, { fingerprint, items: collapsed });
  collapsedTimelineCache.set(items, nextByTools);
  return collapsed;
}

export function getMemoizedCollapsedTimelineFromSession(
  session: SessionConversation | null,
  options?: TimelineBuildOptions
): TextChatTimelineItem[] {
  const items = getMemoizedBuiltTimelineItems(session, options);
  return getMemoizedCollapsedTimelineItems(items, session?.toolExecutions, session?.employeeId);
}

/** Build each normal timeline before merging, so tools never attach to another speaker. */
// Memoized carousel item to prevent re-renders during scroll

export const TextChatTimeline = memo(function TextChatTimeline({
  deviceId,
  // Primary identifiers
  sessionId,
  employeeId,
  todos,
  sessionProp,
  agentOverride = null,
  filteredExamplePhrases,
  formatTimestamp = (date: Date): string => defaultFormatTimestamp(date),

  // Action callbacks
  onLiveStreamPreviewOpen,

  // Optional UI props
  streamingText,
  isStreamingTextSyntheticFiller,
  pendingToolApproval,
  pendingNativeInput: liveNativeInput,
  approvingToolId,
  onReviewPendingApproval,
  pendingApprovalCard,
  taskActionCard,
  taskReviewCard,
  showTaskCompletionSummary,
  showHiddenMessages,
  conversationOnly = false,
  userMessageSentCounter,
  conversationLoading = false,
  isRequestInFlight,
  localUserMessagePending,
  isChatActiveOverride,
  hasOlderHistory,
  onlyOlderTools = false,
  loadingOlderHistory,
  olderHistoryLoadFailed = false,
  olderHistoryUnavailable,
  olderHistoryReconnectingTo,
  skippedHistoryHandoffIds,
  olderHistoryVersion,
  onSkipOlderHistory,
  onLoadOlderHistory,
  onReadingHistoryChange,

  // Optional callbacks and dialog state
  onExamplePhraseSelect,
  showExampleChipsInEmptyState,
  onToolDialogToggle,
  exampleCarouselVariant,
  isDialogOpen,
  onAssistantDialogOpen,
  onOpenTodoDialog,
  hidePrewarmGreeting = false,
  compactSizing = false,
  taskTriggerBanner,
  followUpSuggestionsRef,
  followUpHelperText,
  analyticsContext,
}: TextChatTimelineProps) {
  const { t } = useTypedTranslation();
  // ============================================================================
  // Store reads - session data
  // ============================================================================
  // Select directly from conversations to ensure proper Zustand subscription
  const storeConversation = useSessionConversationStore(state =>
    sessionId ? (state.conversations[sessionId] ?? null) : null
  );

  // Use sessionProp if provided (for backward compatibility), otherwise use store
  const session = useMemo((): SessionConversation => {
    if (sessionProp) {
      return sessionProp;
    }
    if (storeConversation) {
      return storeConversation;
    }
    // Create a minimal placeholder if no session available
    const now = new Date();
    return {
      id: sessionId,
      employeeId,
      agentName: '',
      sessionPath: '',
      startTime: now,
      lastActivity: now,
      title: '',
      messages: [],
      toolExecutions: [],
      sessionContext: {},
    };
  }, [sessionProp, storeConversation, sessionId, employeeId]);

  // ============================================================================
  // Store reads - agent data
  // Falls back to agentOverride for remote chat where agent is not in store
  // ============================================================================
  const agents = useAgentStore(state => state.agents);
  const agentFromStore = useMemo(
    () => agents.find(a => a.id === employeeId) ?? null,
    [agents, employeeId]
  );
  const agent = agentOverride ?? agentFromStore;

  const agentName = useMemo(() => {
    // The loaded conversation owns its speaker identity. A workspace/agent overlay
    // can still contain the previously selected employee while auth refreshes.
    if (session.agentName) return session.agentName;
    if (agent?.id === session.employeeId && agent.name) return agent.name;
    return null;
  }, [agent?.id, agent?.name, session.employeeId, session.agentName]);
  const reassignmentHistory = useMemo(() => (
    [...(session.sessionContext?.taskReassignmentHistory ?? [])].sort((a, b) => a.at - b.at)
  ), [session.sessionContext?.taskReassignmentHistory]);
  const reassignmentTaskId = resolveSessionTaskId(session);
  const { employees: reassignmentEmployees } = useTaskEmployeeDirectory(
    { employeeId, deviceId: deviceId ?? session.sessionContext?.deviceId ?? '' },
    reassignmentHistory.some(move => !move.source.name || !move.destination.name)
  );
  const reassignmentName = (target: TaskReassignmentActivity['source']) =>
    target.name?.trim() ||
    (target.sessionId === session.id && target.employeeId === session.employeeId ? agentName : null) ||
    reassignmentEmployees.find(employee =>
      employee.deviceId === target.deviceId && employee.employeeId === target.employeeId
    )?.name;
  // " (gpt-6.2-sol, high)": what each side ran at the hand-off; empty when unknown.
  const reassignmentModel = (target: TaskReassignmentActivity['source']) => {
    const parts = [target.model, target.reasoningEffort].filter(Boolean);
    return parts.length ? ` (${parts.join(', ')})` : '';
  };

  // Get user info for variable substitution in streaming text
  const { user } = useAuth();
  const userInfoForSubstitution = useMemo((): UserInfoForSubstitution => {
    const name =
      user?.firstName && user?.lastName ? `${user.firstName} ${user.lastName}` : user?.firstName;
    return {
      firstName: resolveUserGivenName({
        firstName: user?.firstName,
        lastName: user?.lastName,
        name,
        email: user?.email,
      }),
      lastName: user?.lastName,
      name,
      email: user?.email,
    };
  }, [user?.firstName, user?.lastName, user?.email]);

  const isAwaitingUserMessage =
    session.sessionContext?.awaitingUserMessage === true ||
    session.sessionContext?.hiddenUntilUserMessage === true;
  const hasSubmittedUserMessage =
    localUserMessagePending === true ||
    (userMessageSentCounter ?? 0) > 0 ||
    (session.messages ?? []).some(message => message.role === 'user' && message.hidden !== true);
  const effectiveIsAwaitingUserMessage = isAwaitingUserMessage && !hasSubmittedUserMessage;
  const prewarmExamplePhrases = useMemo(() => {
    const raw = session.sessionContext?.prewarmExamplePhrases;
    if (!Array.isArray(raw)) return [];
    return raw
      .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
      .filter((phrase): phrase is string => phrase.length > 0);
  }, [session.sessionContext?.prewarmExamplePhrases]);
  const voiceSessionState = useVoiceSessionStore(state =>
    sessionId ? state.sessions[sessionId] : undefined
  );
  const settingsSessionState = useChatSettingsStore(state =>
    sessionId ? state.sessions[sessionId] : undefined
  );
  const effectiveShowHiddenMessages =
    showHiddenMessages ?? settingsSessionState?.showHiddenMessages ?? false;
  const effectiveShowExampleChipsInEmptyState =
    (showExampleChipsInEmptyState ?? true) && !hasSubmittedUserMessage;
  const effectiveExampleCarouselVariant =
    exampleCarouselVariant ?? (compactSizing ? 'compact' : 'default');
  const effectiveAnalyticsContext = useMemo(
    () =>
      analyticsContext ?? {
        chatMode: voiceSessionState?.isVoiceMode ? ('voice' as const) : ('text' as const),
        sessionId: session.id ?? sessionId,
        employeeId: session.employeeId ?? employeeId,
      },
    [
      employeeId,
      analyticsContext,
      session.employeeId,
      session.id,
      sessionId,
      voiceSessionState?.isVoiceMode,
    ]
  );
  const effectiveFilteredExamplePhrases =
    filteredExamplePhrases ?? voiceSessionState?.textTimelineExamplePhrases ?? [];
  const analyticsSessionId = effectiveAnalyticsContext?.sessionId ?? session.id ?? sessionId;
  const analyticsEmployeeId = effectiveAnalyticsContext?.employeeId ?? session.employeeId ?? employeeId;
  const trackTimelineEvent = useCallback(
    (eventName: string, params?: Record<string, unknown>) => {
      analyticsService.trackEvent(eventName, {
        chat_surface: effectiveAnalyticsContext?.chatSurface,
        chat_mode: effectiveAnalyticsContext?.chatMode,
        session_id: analyticsSessionId || undefined,
        employee_id: analyticsEmployeeId || undefined,
        ...params,
      });
    },
    [
      analyticsEmployeeId,
      effectiveAnalyticsContext?.chatMode,
      effectiveAnalyticsContext?.chatSurface,
      analyticsSessionId,
    ]
  );

  // Check if we should hide prewarm assistant content (including streaming text)
  // This matches the logic in buildTimelineItems for consistency
  const hasVisibleUserMessage = useMemo(() => {
    const sourceMessages = effectiveShowHiddenMessages
      ? (session.messages ?? [])
      : (session.messages ?? []).filter(message => message.hidden !== true);
    return sourceMessages.some(message => message.role === 'user');
  }, [effectiveShowHiddenMessages, session.messages]);

  const examplePhrases = useMemo(() => {
    if (effectiveIsAwaitingUserMessage && prewarmExamplePhrases.length > 0) {
      return prewarmExamplePhrases;
    }
    // Use filtered example phrases if provided (already filtered by ChatDialog controller)
    if (effectiveFilteredExamplePhrases.length > 0) {
      return effectiveFilteredExamplePhrases;
    }
    // Fall back to agent's example phrases
    if (!agent?.examplePhrases) return [];
    return (agent.examplePhrases as Array<string | { phrase: string }>)
      .map(ep => (typeof ep === 'string' ? ep : ep.phrase))
      .filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  }, [
    effectiveFilteredExamplePhrases,
    agent?.examplePhrases,
    effectiveIsAwaitingUserMessage,
    prewarmExamplePhrases,
  ]);

  // ============================================================================
  // Store reads - session streaming state
  // ============================================================================
  const activeSession = useSessionStreamingStore(state =>
    sessionId ? state.activeSessions[sessionId] : undefined
  );
  const isEnded = useSessionStreamingStore(state =>
    sessionId ? Boolean(state.endedSessions[sessionId]) : false
  );
  // Use the store's canonical activity check (status + pending approvals)
  // so remote chat behavior matches desktop during reconnect/race windows.
  const isSessionActive = useSessionStreamingStore(state =>
    sessionId ? state.isActive(sessionId) : false
  );
  const wasSessionManuallyStopped =
    Boolean(activeSession?.status === 'stopped') && !isEnded && !isSessionActive;
  const effectiveStreamingText =
    streamingText ??
    voiceSessionState?.textTimelineStreamingOutput ??
    voiceSessionState?.streamingOutput ??
    '';
  const effectiveIsStreamingTextSyntheticFiller =
    isStreamingTextSyntheticFiller ??
    voiceSessionState?.textTimelineStreamingIsSyntheticFiller ??
    false;
  const effectiveRequestInFlight = isRequestInFlight ?? Boolean(voiceSessionState?.isLoading);
  const effectiveHasOlderHistory =
    hasOlderHistory ?? voiceSessionState?.textTimelineHasOlderHistory ?? false;
  const effectiveLoadingOlderHistory =
    loadingOlderHistory ?? voiceSessionState?.textTimelineLoadingOlderHistory ?? false;
  const requestTextTimelineLoadOlderHistory = useVoiceSessionStore(
    state => state.requestTextTimelineLoadOlderHistory
  );
  const requestTextTimelineAssistantDialogOpen = useVoiceSessionStore(
    state => state.requestTextTimelineAssistantDialogOpen
  );
  const requestTextTimelineTodoDialogOpen = useVoiceSessionStore(
    state => state.requestTextTimelineTodoDialogOpen
  );
  const requestTextTimelineExamplePhraseSelect = useVoiceSessionStore(
    state => state.requestTextTimelineExamplePhraseSelect
  );
  const triggerStreamClick = useVoiceSessionStore(state => state.triggerStreamClick);
  const canRequestOlderHistory = Boolean(onLoadOlderHistory || sessionId);

  // ============================================================================
  // Derived state - timeline items and latest assistant message
  // ============================================================================

  const shouldHidePrewarmGreeting =
    hidePrewarmGreeting || (effectiveIsAwaitingUserMessage && !hasVisibleUserMessage);

  // Tool executions are append-only timeline events. During incremental hydration the
  // conversation payload can briefly omit an execution that was already rendered; retain it
  // for this session and replace it when a newer record with the same identity arrives.
  const timelineToolCacheRef = useRef<{
    sessionId: string;
    tools: ToolExecutionRecord[];
  }>({ sessionId: '', tools: [] });
  const timelineSessionId = session.id ?? sessionId ?? '';
  if (timelineToolCacheRef.current.sessionId !== timelineSessionId) {
    timelineToolCacheRef.current = { sessionId: timelineSessionId, tools: [] };
  }
  const stableToolExecutions = useMemo(() => {
    const tools = mergeTimelineToolExecutions(
      timelineToolCacheRef.current.tools,
      session.toolExecutions ?? []
    );
    timelineToolCacheRef.current = {
      sessionId: timelineSessionId,
      tools: boundTimelineToolExecutions(tools),
    };
    return tools;
  }, [session.toolExecutions, timelineSessionId]);
  const timelineSession = useMemo(
    () =>
      stableToolExecutions === session.toolExecutions
        ? session
        : { ...session, toolExecutions: stableToolExecutions },
    [session, stableToolExecutions]
  );

  // Build timeline items internally from session. lastActivity and live-stream
  // snapshot churn must not rebuild the message/tool tree.
  const items = useMemo(
    () =>
      getMemoizedBuiltTimelineItems(timelineSession, {
        includeHiddenMessages: effectiveShowHiddenMessages,
        hidePrewarmGreeting: shouldHidePrewarmGreeting,
        todos,
        hasOlderHistory: effectiveHasOlderHistory && !onlyOlderTools,
      }),
    [
      effectiveHasOlderHistory,
      onlyOlderTools,
      effectiveShowHiddenMessages,
      shouldHidePrewarmGreeting,
      timelineSession.id,
      timelineSession.messages,
      timelineSession.messages?.length,
      timelineSession.sessionContext,
      timelineSession.startTime,
      timelineSession.title,
      timelineSession.toolExecutions,
      fingerprintToolList(timelineSession.toolExecutions),
      todos,
    ]
  );

  // Use controller hook to get store values and local UI state
  const controller = useTextChatTimelineController({
    sessionId,
  });

  // Destructure controller state
  const {
    isStreaming,
    collapsedMessages,
    onToggleMessageCollapsed,
  } = controller;
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const timelineContentRef = useRef<HTMLDivElement | null>(null);
  const updateIsAtBottomRef = useRef<() => void>(() => {});

  useEffect(() => {
    const handleTimelineCopy = (event: ClipboardEvent) => {
      const container = scrollContainerRef.current;
      const selection = window.getSelection();
      if (
        !container ||
        !selection ||
        selection.isCollapsed ||
        !selection.anchorNode ||
        !selection.focusNode ||
        !container.contains(selection.anchorNode) ||
        !container.contains(selection.focusNode)
      ) {
        return;
      }

      const selectedText = selection.toString();
      if (!selectedText || !event.clipboardData) {
        return;
      }

      event.clipboardData.setData('text/plain', selectedText);
      event.preventDefault();
    };

    document.addEventListener('copy', handleTimelineCopy, true);
    return () => document.removeEventListener('copy', handleTimelineCopy, true);
  }, []);

  const releaseComposerFocusForTimelineSelection = useCallback(() => {
    const container = scrollContainerRef.current;
    const activeElement = document.activeElement;
    if (
      !container ||
      !(activeElement instanceof HTMLElement) ||
      container.contains(activeElement)
    ) {
      return;
    }

    const isEditable =
      activeElement instanceof HTMLInputElement ||
      activeElement instanceof HTMLTextAreaElement ||
      activeElement.isContentEditable;
    if (isEditable) {
      activeElement.blur();
    }
  }, []);
  const olderHistoryRestoreRef = useRef<{
    previousScrollHeight: number;
    previousScrollTop: number;
    preserveReceiptPosition: boolean;
    anchor: { key: string; offset: number } | null;
    // First rendered row when the load began; restoration applies only once
    // older rows have actually been prepended above it.
    firstEntryKey: string | null;
    pending: boolean;
  } | null>(null);
  const isFinalizationApproval = useMemo(() => {
    if (!pendingToolApproval?.tool) {
      return false;
    }
    const toolId =
      (typeof pendingToolApproval.tool.presentation?.resolvedToolId === 'string' &&
      pendingToolApproval.tool.presentation.resolvedToolId.trim().length > 0
        ? pendingToolApproval.tool.presentation.resolvedToolId
        : pendingToolApproval.tool.name) ?? '';
    const args =
      pendingToolApproval.tool.arguments && typeof pendingToolApproval.tool.arguments === 'object'
        ? (pendingToolApproval.tool.arguments as Record<string, unknown>)
        : null;
    return isFinalizationSystemTool(toolId, args, null);
  }, [pendingToolApproval]);
  const shouldShowPendingApprovalBanner =
    Boolean(pendingToolApproval) &&
    pendingToolApproval?.status === 'pending' &&
    !isFinalizationApproval;
  const pendingApproval = shouldShowPendingApprovalBanner ? pendingToolApproval : null;
  const hasUserMessage = hasVisibleUserMessage;
  const hasLocalPendingRequest = effectiveRequestInFlight;
  const hasInProgressToolExecution = useMemo(
    () => (session.toolExecutions ?? []).some(isToolExecutionInProgress),
    [session.toolExecutions]
  );
  const sessionActivityActive = isChatActiveOverride ?? isSessionActive;
  const isAssistantTurnActive =
    !wasSessionManuallyStopped &&
    (sessionActivityActive ||
      hasLocalPendingRequest ||
      hasInProgressToolExecution ||
      shouldShowPendingApprovalBanner ||
      Boolean(effectiveStreamingText.trim().length));
  const pendingNativeInput = liveNativeInput !== undefined
    ? getPendingNativeInput(liveNativeInput, sessionId, employeeId)
    : getPendingNativeInput(pendingToolApproval, sessionId, employeeId) ??
      getPendingNativeInput(session.pausedAction, sessionId, employeeId);
  const pendingNativeRequest = pendingNativeInput?.userInputRequest;
  const hasTaskReviewCard = Boolean(taskReviewCard);
  const taskCompletionItem = useMemo<TextChatTimelineItem | null>(() => {
    if (!hasTaskReviewCard && !showTaskCompletionSummary) return null;
    const summaries = new Set<string>();
    let completedAt = 0;
    for (const todo of todos ?? []) {
      if ((todo.type && todo.type !== 'todo') || todo.status !== 'completed') continue;
      const summary = todo.completionSummary?.trim();
      if (!summary) continue;
      summaries.add(summary);
      completedAt = Math.max(completedAt, Date.parse(todo.completedAt ?? todo.updatedAt) || 0);
    }
    if (!summaries.size) return null;
    const timestamp = new Date(completedAt);
    return {
      type: 'message',
      timestamp,
      data: {
        id: `${sessionId}:task-completion-summary`,
        role: 'assistant',
        content: [...summaries].join('\n\n'),
        timestamp,
        messageType: 'message',
        finalized: true,
      } satisfies SessionMessage,
    };
  }, [hasTaskReviewCard, showTaskCompletionSummary, todos, sessionId]);
  const hasLaterTaskPrompt = useMemo(() => {
    const completedAt = taskCompletionItem?.timestamp.getTime();
    return Boolean(completedAt && items.some(item =>
      isTimelineUserPrompt(item) && item.timestamp.getTime() > completedAt
    ));
  }, [items, taskCompletionItem]);
  const reviewTaskCompletionItem = hasTaskReviewCard && !hasLaterTaskPrompt ? taskCompletionItem : null;
  const historicalTaskCompletionItem = reviewTaskCompletionItem ? null : taskCompletionItem;
  const displayItems = useMemo(() => {
    const baseTimeline = getMemoizedCollapsedTimelineItems(
      items,
      stableToolExecutions,
      session?.employeeId
    );
    const reminderItems: TextChatTimelineItem[] = stableToolExecutions.flatMap(tool => {
      const text = toolReminderText(tool);
      const startedAt = toTimestampValue(tool.timestamp);
      if (!text || tool.result == null || startedAt === null) return [];
      const timestamp = new Date(startedAt + (tool.duration ?? 0));
      return Number.isFinite(timestamp.getTime()) ? [{ type: 'agent-hint' as const, timestamp, data: { ...tool, reminderText: text } }] : [];
    });
    const timeline = addTaskReassignmentEntries([...baseTimeline, ...reminderItems], {
      sessionId: session.id,
      employeeId: session.employeeId,
      deviceId: session.sessionContext?.deviceId,
      taskId: reassignmentTaskId,
    }, reassignmentHistory).sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    const collapsed = keepAgentActivityTogether(timeline);
    if (historicalTaskCompletionItem) {
      const nextItem = collapsed.findIndex(item => item.timestamp > historicalTaskCompletionItem.timestamp);
      collapsed.splice(nextItem < 0 ? collapsed.length : nextItem, 0, historicalTaskCompletionItem);
    }
    if (pendingNativeRequest) {
      const questionIndex = collapsed.findIndex(item => isNativeInputQuestionMessage(item, pendingNativeRequest));
      if (questionIndex >= 0) {
        if (!canReplyToNativeInput(pendingNativeRequest)) {
          collapsed.splice(questionIndex, 1);
        } else {
          let thoughtIndex = questionIndex;
          while (thoughtIndex + 1 < collapsed.length) {
            const next = collapsed[thoughtIndex + 1];
            if (next.type !== 'message' || getChatCardKind(next.data) !== 'thought') break;
            const turnId = next.data.metadata?.nativeTurnId;
            if (turnId && turnId !== pendingNativeRequest.turnId) break;
            thoughtIndex += 1;
          }
          if (thoughtIndex > questionIndex) {
            const [question] = collapsed.splice(questionIndex, 1);
            collapsed.splice(thoughtIndex, 0, question);
          }
        }
      }
    }
    if (!conversationOnly || effectiveShowHiddenMessages) return collapsed;
    // Mini-chats use the same current thinking card as full chat. Only older
    // reasoning is hidden; activity never gets a separate status/footer card.
    let activeThoughtIndex = -1;
    if (pendingNativeRequest || (isAssistantTurnActive && !effectiveIsAwaitingUserMessage)) {
      for (let index = collapsed.length - 1; index >= 0; index--) {
        const item = collapsed[index];
        if (isTimelineUserPrompt(item)) break;
        if (item.type === 'message' && getChatCardKind(item.data) === 'thought') {
          activeThoughtIndex = index;
          break;
        }
      }
    }
    return collapsed.filter(
      (item, index) => getChatCardKind(item.data) !== 'thought' || index === activeThoughtIndex
    );
  }, [
    items,
    stableToolExecutions,
    historicalTaskCompletionItem,
    reassignmentHistory,
    reassignmentTaskId,
    session.id,
    session.employeeId,
    session.sessionContext?.deviceId,
    pendingNativeRequest,
    conversationOnly,
    effectiveShowHiddenMessages,
    hidePrewarmGreeting,
    isAssistantTurnActive,
    effectiveIsAwaitingUserMessage,
  ]);
  const latestAssistantMessage = useMemo(() => {
    for (let i = displayItems.length - 1; i >= 0; i--) {
      const item = displayItems[i];
      if (item.type === 'message' && item.data?.role === 'assistant' && !isStandaloneActivityCard(item)) {
        return item.data as SessionConversation['messages'][number];
      }
    }
    return null;
  }, [displayItems]);
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      (!(window as Window & { __AGLIT_MOBILE_CLIENT__?: boolean }).__AGLIT_MOBILE_CLIENT__ &&
        !(window as Window & { ReactNativeWebView?: unknown }).ReactNativeWebView)
    ) {
      return;
    }
    const container = scrollContainerRef.current;
    console.log('[mobile-chat-debug] TextChatTimeline items', {
      sessionId: session.id ?? sessionId,
      rawItems: items.length,
      displayItems: displayItems.length,
      messageCount: session.messages?.length ?? 0,
      toolExecutionCount: session.toolExecutions?.length ?? 0,
      scrollTop: container?.scrollTop ?? null,
      scrollHeight: container?.scrollHeight ?? null,
      clientHeight: container?.clientHeight ?? null,
    });
  }, [
    displayItems.length,
    items.length,
    session.id,
    session.messages?.length,
    session.toolExecutions?.length,
    sessionId,
  ]);
  useEffect(() => {
    const hasApprovalDebugState = Boolean(pendingToolApproval);
    if (!ENABLE_TOOL_APPROVAL_DEBUG_LOGS || !hasApprovalDebugState) {
      return;
    }
    console.warn(
      `[ToolApprovalDebug][TextChatTimeline] ${JSON.stringify({
        sessionId,
        pendingToolApproval: pendingToolApproval
          ? { id: pendingToolApproval.id, status: pendingToolApproval.status }
          : null,
        shouldShowPendingApprovalBanner,
        pendingApproval: pendingApproval
          ? { id: pendingApproval.id, status: pendingApproval.status }
          : null,
        isFinalizationApproval,
      })}`
    );
  }, [
    isFinalizationApproval,
    pendingApproval,
    pendingToolApproval,
    sessionId,
    shouldShowPendingApprovalBanner,
  ]);
  // Follow until the reader scrolls up; sends and returning to bottom resume it.
  const [isAtBottom, setIsAtBottom] = useState(() =>
    timelineScrollRestoration.followsEnd(session.id || sessionId || '')
  );
  const isAtBottomRef = useRef(isAtBottom);
  useLayoutEffect(() => {
    onReadingHistoryChange?.(!isAtBottom);
  }, [isAtBottom, onReadingHistoryChange]);
  useLayoutEffect(() => () => {
    onReadingHistoryChange?.(false);
  }, [onReadingHistoryChange]);
  const [canJumpToLatest, setCanJumpToLatest] = useState(false);
  const updateJumpToLatestVisibility = useCallback((container: HTMLDivElement) => {
    setCanJumpToLatest(
      container.clientHeight > 0 &&
      (Boolean(timelineContentRef.current?.style.minHeight) ||
        !isTimelineAtBottom(container.scrollHeight, container.scrollTop, container.clientHeight))
    );
  }, []);
  const timelineTouchYRef = useRef<number | null>(null);
  const olderHistoryBoundaryRef = useRef<HTMLDivElement | null>(null);
  const contentResizeFrameRef = useRef<number | null>(null);
  const smoothScrollFrameRef = useRef<number | null>(null);
  const olderHistoryLoadPendingRef = useRef(false);
  const timelineKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return displayItems.map((item, index) => {
      const base = buildTimelineItemKey(session.id, item, index);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      return count === 0 ? base : `${base}-dup-${count}`;
    });
  }, [displayItems, session.id]);
  // Row window (TIMELINE_ROW_WINDOW): the key of the first mounted row. Keyed by
  // row, so streamed rows append inside the window and fetched pages prepend
  // above it without moving what is mounted.
  const rowWindowRef = useRef({
    sessionKey: null as string | null,
    startKey: null as string | null,
    // A restored reading position may sit in older rows: mount every row until
    // the reader is back at the end.
    mountAll: false,
    // Mount the next older rows on the next render (local reveal or a fetched page).
    reveal: false,
  });
  const [rowWindowVersion, setRowWindowVersion] = useState(0);
  const rowWindowStart = (() => {
    const state = rowWindowRef.current;
    const sessionKey = session.id || sessionId || '';
    if (state.sessionKey !== sessionKey) {
      state.sessionKey = sessionKey;
      state.startKey = null;
      state.reveal = false;
      state.mountAll = !isAtBottomRef.current;
    }
    if (state.mountAll) {
      state.startKey = null;
      return 0;
    }
    let start = state.startKey === null ? -1 : timelineKeys.indexOf(state.startKey);
    if (start < 0) start = Math.max(0, timelineKeys.length - TIMELINE_ROW_WINDOW);
    if (state.reveal && start > 0) {
      start = Math.max(0, start - TIMELINE_ROW_WINDOW);
      state.reveal = false;
    }
    state.startKey = timelineKeys[start] ?? null;
    return start;
  })();
  const rowWindowStartRef = useRef(rowWindowStart);
  rowWindowStartRef.current = rowWindowStart;
  // Returning to the end trims the window back to the newest rows. Trimmed rows
  // are above the viewport, so the visible rows do not move.
  useEffect(() => {
    if (!isAtBottom || olderHistoryRestoreRef.current?.pending) return;
    const state = rowWindowRef.current;
    if (!state.mountAll && timelineKeys.length - rowWindowStartRef.current <= TIMELINE_ROW_WINDOW) return;
    state.mountAll = false;
    state.reveal = false;
    state.startKey = null;
    setRowWindowVersion(version => version + 1);
    // Only the transition to the end trims; reveals while at the end must not loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAtBottom]);
  const [selectedTool, setSelectedTool] = useState<ToolExecutionRecord | null>(null);
  const [assistantDialogPayload, setAssistantDialogPayload] =
    useState<AssistantChainDialogPayload | null>(null);
  const assistantDialogToolExecutions = useMemo(() => {
    if (!assistantDialogPayload?.messages.length) return [];
    const timestamps = assistantDialogPayload.messages
      .map(message => toTimestampValue(message.timestamp))
      .filter((timestamp): timestamp is number => timestamp !== null);
    if (!timestamps.length) return [];
    const anchor = Math.min(...timestamps);
    const userTimestamps = session.messages
      .filter(message => message.role === 'user')
      .map(message => toTimestampValue(message.timestamp))
      .filter((timestamp): timestamp is number => timestamp !== null)
      .sort((a, b) => a - b);
    const start = userTimestamps.filter(timestamp => timestamp <= anchor).at(-1) ?? -Infinity;
    const end = userTimestamps.find(timestamp => timestamp > anchor) ?? Infinity;
    return (session.toolExecutions ?? []).filter(tool => {
      if (isUserTimelineExecution(tool)) return false;
      const timestamp = resolveToolTimelineTimestamp(tool);
      return Number.isFinite(timestamp) && timestamp >= start && timestamp < end;
    });
  }, [assistantDialogPayload, session.messages, session.toolExecutions]);
  const [assistantDialogTargetKey, setAssistantDialogTargetKey] = useState<string | null>(null);
  const assistantDialogOpenRef = useRef(false);
  const assistantDialogScrollRef = useRef<HTMLDivElement | null>(null);
  const toolDetailOpenRef = useRef(false);
  const fullToolHydrationInflightRef = useRef<Record<string, boolean>>({});
  const lastRenderedAssistantKeyRef = useRef<string | null>(null);
  const streamingPreviewVisibleRef = useRef(false);
  useEffect(() => {
    if (!effectiveLoadingOlderHistory && !onLoadOlderHistory) {
      olderHistoryLoadPendingRef.current = false;
    }
  }, [effectiveLoadingOlderHistory, onLoadOlderHistory]);
  useEffect(() => {
    const isOpen = Boolean(assistantDialogPayload);
    if (isOpen && !assistantDialogOpenRef.current) {
      trackTimelineEvent('chat_assistant_reasoning_dialog_opened');
      if (onAssistantDialogOpen) {
        onAssistantDialogOpen();
      } else {
        requestTextTimelineAssistantDialogOpen(sessionId);
      }
      // Scroll to bottom when dialog opens
      requestAnimationFrame(() => {
        if (assistantDialogScrollRef.current) {
          assistantDialogScrollRef.current.scrollTop =
            assistantDialogScrollRef.current.scrollHeight;
        }
      });
    } else if (!isOpen && assistantDialogOpenRef.current) {
      trackTimelineEvent('chat_assistant_reasoning_dialog_closed');
    }
    assistantDialogOpenRef.current = isOpen;
  }, [
    assistantDialogPayload,
    onAssistantDialogOpen,
    requestTextTimelineAssistantDialogOpen,
    sessionId,
    trackTimelineEvent,
  ]);
  const derivedAgentName = useMemo(() => {
    const fromProp = typeof agentName === 'string' ? agentName.trim() : '';
    if (fromProp) {
      return fromProp;
    }
    const sessionName =
      typeof session.agentName === 'string' && session.agentName.trim().length > 0
        ? session.agentName.trim()
        : '';
    if (sessionName) {
      return sessionName;
    }
    return 'This agent';
  }, [agentName, session.agentName]);

  const trimmedExamplePhrases = useMemo(
    () =>
      examplePhrases
        .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
        .filter((phrase): phrase is string => Boolean(phrase)),
    [examplePhrases]
  );

  const prewarmGreeting =
    typeof session.sessionContext?.prewarmGreeting === 'string'
      ? session.sessionContext.prewarmGreeting.trim()
      : '';
  const latestActiveThought = useMemo(() => {
    if (!isAssistantTurnActive) return null;
    for (let index = displayItems.length - 1; index >= 0; index--) {
      const item = displayItems[index];
      if (item.type !== 'message' || item.data.role !== 'assistant') return null;
      if (getChatCardKind(item.data) === 'thought') return item.data;
    }
    return null;
  }, [displayItems, isAssistantTurnActive]);
  const latestAssistantCard = latestActiveThought ?? latestAssistantMessage;
  // Show the thinking banner from the same active-turn state used by assistant cards and stop controls.
  const showStreamingBanner =
    isAssistantTurnActive &&
    !effectiveIsAwaitingUserMessage &&
    hasUserMessage &&
    (hasLocalPendingRequest ||
      (sessionActivityActive && hasInProgressToolExecution) ||
      Boolean(effectiveStreamingText.trim().length));

  const isCompactExampleCarousel = effectiveExampleCarouselVariant === 'compact';
  const timelineMessagePaddingClass = compactSizing ? 'px-1' : 'px-1 sm:px-3';
  const timelineEmptyStatePaddingClass = compactSizing ? 'px-4 py-4' : 'px-4 py-4 sm:px-6 sm:py-4';
  const timelineEmptyStateGapClass = compactSizing ? 'gap-2' : 'gap-2 sm:gap-4';
  const timelineEmptyStateInnerPaddingClass = compactSizing ? 'px-2' : 'px-2 sm:px-0';
  const timelineConversationPaddingClass = compactSizing
    ? 'pt-4 pb-1'
    : 'pt-4 pb-1 sm:pt-4 sm:pb-3';
  const assistantStreamingTextClass = 'text-sm leading-relaxed';
  const assistantDialogTimelineClass = compactSizing
    ? 'max-h-[70vh]'
    : 'max-h-[70vh] sm:max-h-[76vh]';
  const examplePhraseCount = trimmedExamplePhrases.length;
  const targetVisibleCount = isCompactExampleCarousel ? 1 : 2;
  const visibleExampleCount = Math.min(
    targetVisibleCount,
    examplePhraseCount || targetVisibleCount
  );
  const [exampleOffset, setExampleOffset] = useState(0);
  const carouselIndexRef = useRef(0);

  // Track container width to switch to swipeable mode when narrow
  const exampleCarouselContainerRef = useRef<HTMLDivElement | null>(null);
  const [isNarrowWidth, setIsNarrowWidth] = useState(false);
  const [carouselViewportReady, setCarouselViewportReady] = useState(false);
  const shouldUseSwipeableCarousel =
    carouselViewportReady && (isNarrowWidth || isCompactExampleCarousel || examplePhraseCount > 3);

  useEffect(() => {
    const container = exampleCarouselContainerRef.current;
    if (!container) return;

    const checkWidth = () => {
      const width = container.offsetWidth;
      const nextReady = width > 0;
      const nextIsNarrow = nextReady && width < 400;
      setCarouselViewportReady(previous => (previous === nextReady ? previous : nextReady));
      setIsNarrowWidth(previous => (previous === nextIsNarrow ? previous : nextIsNarrow));
    };

    checkWidth();

    const resizeObserver = new ResizeObserver(checkWidth);
    resizeObserver.observe(container);

    return () => resizeObserver.disconnect();
  }, [conversationLoading, effectiveShowExampleChipsInEmptyState, examplePhraseCount]);

  useEffect(() => {
    setExampleOffset(0);
    carouselIndexRef.current = 0;
  }, [examplePhraseCount]);

  const maxExampleOffset = useMemo(() => {
    if (examplePhraseCount <= visibleExampleCount) {
      return 0;
    }
    return Math.max(examplePhraseCount - visibleExampleCount, 0);
  }, [examplePhraseCount, visibleExampleCount]);

  const visibleExamplePhrases = useMemo<{ phrase: string | null; key: string }[]>(() => {
    if (examplePhraseCount === 0) {
      return [];
    }

    const start = Math.min(exampleOffset, maxExampleOffset);
    const end = Math.min(start + visibleExampleCount, examplePhraseCount);
    const entries: { phrase: string | null; key: string }[] = trimmedExamplePhrases
      .slice(start, end)
      .map((phrase, idx) => ({
        phrase,
        key: `${start + idx}-${phrase}`,
      }));

    if (entries.length < visibleExampleCount) {
      const placeholderStart = start + entries.length;
      for (let i = 0; i < visibleExampleCount - entries.length; i += 1) {
        entries.push({
          phrase: null,
          key: `placeholder-${placeholderStart + i}`,
        });
      }
    }

    return entries;
  }, [
    exampleOffset,
    examplePhraseCount,
    maxExampleOffset,
    trimmedExamplePhrases,
    visibleExampleCount,
  ]);

  const canStepPrev =
    examplePhraseCount > visibleExampleCount && exampleOffset > 0 && maxExampleOffset > 0;
  const canStepNext = examplePhraseCount > visibleExampleCount && exampleOffset < maxExampleOffset;

  const [compactCarouselPageIndex, setCompactCarouselPageIndex] = useState(0);
  const compactCarouselNodeRef = useRef<HTMLDivElement | null>(null);
  const compactCarouselPageIndexRef = useRef(0);
  const [carouselAutoSwipeDisabled, setCarouselAutoSwipeDisabled] = useState(false);
  const carouselAutoSwipeDisabledRef = useRef(false);

  const disableCarouselAutoSwipe = useCallback(() => {
    if (carouselAutoSwipeDisabledRef.current) {
      return;
    }
    carouselAutoSwipeDisabledRef.current = true;
    setCarouselAutoSwipeDisabled(true);
  }, []);

  const enableCarouselAutoSwipe = useCallback(() => {
    if (!carouselAutoSwipeDisabledRef.current) {
      return;
    }
    carouselAutoSwipeDisabledRef.current = false;
    setCarouselAutoSwipeDisabled(false);
  }, []);

  useEffect(() => {
    compactCarouselPageIndexRef.current = compactCarouselPageIndex;
  }, [compactCarouselPageIndex]);

  useEffect(() => {
    if (!isDialogOpen) {
      return;
    }
    carouselAutoSwipeDisabledRef.current = false;
    setCarouselAutoSwipeDisabled(false);
  }, [examplePhraseCount, isDialogOpen, session.id]);

  // Calculate number of pages (groups of 2)
  const swipeablePageCount = Math.ceil(trimmedExamplePhrases.length / 2);

  const compactCarouselRef = useCallback((node: HTMLDivElement | null) => {
    compactCarouselNodeRef.current = node;
  }, []);

  useEffect(() => {
    const node = compactCarouselNodeRef.current;
    if (
      !node ||
      node.offsetWidth <= 0 ||
      trimmedExamplePhrases.length <= 3 ||
      !shouldUseSwipeableCarousel
    ) {
      return;
    }

    const updateClosestPage = () => {
      if (node.offsetWidth <= 0) {
        return;
      }
      const pageCount = node.children.length;
      if (pageCount === 0) {
        setCompactCarouselPageIndex(previous => (previous === 0 ? previous : 0));
        return;
      }
      // Pages are one viewport wide, so the page follows from scrollLeft alone.
      // Measuring every page rect here forced a layout on each scroll frame.
      const closestPageIndex = Math.max(
        0,
        Math.min(pageCount - 1, Math.round(node.scrollLeft / Math.max(1, node.clientWidth)))
      );

      setCompactCarouselPageIndex(previous =>
        previous === closestPageIndex ? previous : closestPageIndex
      );
    };

    updateClosestPage();

    const handleUserInteraction = () => {
      disableCarouselAutoSwipe();
    };
    const handleMouseResume = () => {
      enableCarouselAutoSwipe();
    };

    node.addEventListener('scroll', updateClosestPage, { passive: true });
    node.addEventListener('wheel', handleUserInteraction, { passive: true });
    node.addEventListener('touchstart', handleUserInteraction, { passive: true });
    node.addEventListener('pointerdown', handleUserInteraction, { passive: true });
    node.addEventListener('mouseenter', handleMouseResume, { passive: true });
    node.addEventListener('mousemove', handleMouseResume, { passive: true });

    return () => {
      node.removeEventListener('scroll', updateClosestPage);
      node.removeEventListener('wheel', handleUserInteraction);
      node.removeEventListener('touchstart', handleUserInteraction);
      node.removeEventListener('pointerdown', handleUserInteraction);
      node.removeEventListener('mouseenter', handleMouseResume);
      node.removeEventListener('mousemove', handleMouseResume);
    };
  }, [
    carouselViewportReady,
    disableCarouselAutoSwipe,
    enableCarouselAutoSwipe,
    shouldUseSwipeableCarousel,
    trimmedExamplePhrases.length,
  ]);

  useEffect(() => {
    if (!shouldUseSwipeableCarousel || swipeablePageCount <= 1 || carouselAutoSwipeDisabled) {
      return;
    }
    const node = compactCarouselNodeRef.current;
    if (!node || node.offsetWidth <= 0) {
      return;
    }

    // The browser animates the scroll natively. A JavaScript frame loop per
    // carousel kept the /chats renderer busy, since every empty chat card has one.
    const animateScrollTo = (targetLeft: number) => {
      if (Math.abs(targetLeft - node.scrollLeft) < 1) {
        return;
      }
      node.scrollTo({ left: targetLeft, behavior: 'smooth' });
    };

    // Only swipe while the carousel is on screen and the tab is visible.
    let onScreen = true;
    const observer =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver(entries => {
            for (const entry of entries) onScreen = entry.isIntersecting;
          })
        : null;
    observer?.observe(node);

    const intervalId = window.setInterval(() => {
      if (carouselAutoSwipeDisabledRef.current || !onScreen || document.hidden) {
        return;
      }
      const nextIndex = (compactCarouselPageIndexRef.current + 1) % swipeablePageCount;
      animateScrollTo(node.clientWidth * nextIndex);
    }, EXAMPLE_CAROUSEL_AUTO_SWIPE_INTERVAL_MS);

    return () => {
      window.clearInterval(intervalId);
      observer?.disconnect();
    };
  }, [
    carouselAutoSwipeDisabled,
    carouselViewportReady,
    shouldUseSwipeableCarousel,
    swipeablePageCount,
  ]);

  // Memoize the select handler to prevent re-renders of child buttons
  const handlePhraseSelect = useCallback(
    (phrase: string) => {
      trackTimelineEvent('chat_example_phrase_selected', {
        phrase_length: phrase.length,
      });
      if (onExamplePhraseSelect) {
        onExamplePhraseSelect(phrase);
        return;
      }
      requestTextTimelineExamplePhraseSelect(sessionId, phrase);
    },
    [onExamplePhraseSelect, requestTextTimelineExamplePhraseSelect, sessionId, trackTimelineEvent]
  );

  const handleExamplePrev = useCallback(() => {
    if (examplePhraseCount <= visibleExampleCount) {
      return;
    }
    trackTimelineEvent('chat_example_carousel_navigated', { direction: 'prev' });
    setExampleOffset(prev => {
      if (prev === 0) {
        return prev;
      }
      return Math.max(prev - visibleExampleCount, 0);
    });
  }, [examplePhraseCount, trackTimelineEvent, visibleExampleCount]);

  const handleExampleNext = useCallback(() => {
    if (examplePhraseCount <= visibleExampleCount) {
      return;
    }
    trackTimelineEvent('chat_example_carousel_navigated', { direction: 'next' });
    setExampleOffset(prev => {
      if (prev >= maxExampleOffset) {
        return prev;
      }
      return Math.min(prev + visibleExampleCount, maxExampleOffset);
    });
  }, [examplePhraseCount, maxExampleOffset, trackTimelineEvent, visibleExampleCount]);

  const handleAssistantCardClick = useCallback(
    (messageKey: string, fallbackMessage: AssistantChainMessage) => {
      if (!messageKey) {
        return;
      }
      setAssistantDialogTargetKey(messageKey);
      const targetEntry = displayItems.find(
        entry =>
          entry.type === 'message' &&
          entry.data?.role === 'assistant' &&
          buildAssistantMessageKey(entry.data as AssistantChainMessage) === messageKey
      );
      if (targetEntry) {
        const dialogChain = buildAssistantDialogChain(targetEntry.data as AssistantChainMessage);
        setAssistantDialogPayload({ messages: dialogChain });
        return;
      }
      const fallbackChain = buildAssistantDialogChain(fallbackMessage);
      setAssistantDialogPayload({ messages: fallbackChain });
    },
    [displayItems]
  );

  useEffect(() => {
    if (!assistantDialogTargetKey) {
      return;
    }
    // First try to find by exact key match
    let targetEntry = displayItems.find(
      entry =>
        entry.type === 'message' &&
        entry.data?.role === 'assistant' &&
        buildAssistantMessageKey(entry.data as AssistantChainMessage) === assistantDialogTargetKey
    );
    // If not found and session is active, use the latest assistant message
    // This handles the case where new thoughts arrive and the key changes
    if (!targetEntry && isSessionActive) {
      const assistantEntries = displayItems.filter(
        entry => entry.type === 'message' && entry.data?.role === 'assistant'
      );
      targetEntry = assistantEntries[assistantEntries.length - 1];
      // Update the target key to match the new entry
      if (targetEntry) {
        const newKey = buildAssistantMessageKey(targetEntry.data as AssistantChainMessage);
        if (newKey !== assistantDialogTargetKey) {
          setAssistantDialogTargetKey(newKey);
        }
      }
    }
    if (targetEntry) {
      const latestChain = buildAssistantDialogChain(targetEntry.data as AssistantChainMessage);
      setAssistantDialogPayload(prev => {
        if (prev && areAssistantChainsEqual(prev.messages, latestChain)) {
          return prev;
        }
        return { messages: latestChain };
      });
    }
  }, [assistantDialogTargetKey, displayItems, isSessionActive]);

  useEffect(() => {
    onToolDialogToggle?.(Boolean(selectedTool));
  }, [selectedTool, onToolDialogToggle]);

  const closeAssistantDialog = useCallback(() => {
    setAssistantDialogTargetKey(null);
    setAssistantDialogPayload(null);
  }, []);

  const resolveToolExecutionOffset = useCallback(
    (targetTool: ToolExecutionRecord): number | null => {
      const loadedTools = session.toolExecutions ?? [];
      if (loadedTools.length === 0) {
        return null;
      }
      const targetId = typeof targetTool.id === 'string' ? targetTool.id.trim() : '';
      const matchedById =
        targetId.length > 0
          ? loadedTools.findIndex(
              candidate => typeof candidate.id === 'string' && candidate.id.trim() === targetId
            )
          : -1;
      const matchedIndex =
        matchedById >= 0
          ? matchedById
          : (() => {
              const targetKey = resolveToolExecutionKey(targetTool, 'selected-tool');
              return loadedTools.findIndex((candidate, index) => {
                const candidateKey = resolveToolExecutionKey(candidate, `candidate-${index}`);
                return candidateKey === targetKey;
              });
            })();
      if (matchedIndex < 0) {
        return null;
      }
      return Math.max(0, loadedTools.length - 1 - matchedIndex);
    },
    [session.toolExecutions]
  );

  const hydrateToolDetailExecution = useCallback(
    async (tool: ToolExecutionRecord) => {
      if (hasFullToolDataHydrated(tool)) {
        return;
      }
      const toolExecutionId = typeof tool.id === 'string' ? tool.id.trim() : '';
      if (!toolExecutionId) {
        return;
      }
      if (fullToolHydrationInflightRef.current[toolExecutionId]) {
        return;
      }

      fullToolHydrationInflightRef.current[toolExecutionId] = true;

      const extractToolFromConversation = (conversation: unknown): ToolExecutionRecord | null => {
        if (
          !conversation ||
          typeof conversation !== 'object' ||
          !('toolExecutions' in conversation) ||
          !Array.isArray(conversation.toolExecutions)
        ) {
          return null;
        }
        const byId = conversation.toolExecutions.find(candidate =>
          typeof candidate.id === 'string' && candidate.id.trim().length > 0
            ? candidate.id.trim() === toolExecutionId
            : false
        );
        if (byId) {
          return byId;
        }
        const targetKey = resolveToolExecutionKey(tool, 'selected-tool');
        return (
          conversation.toolExecutions.find((candidate, index) => {
            const candidateKey = resolveToolExecutionKey(candidate, `candidate-${index}`);
            return candidateKey === targetKey;
          }) ?? null
        );
      };

      try {
        const offset = resolveToolExecutionOffset(tool);
        const historicalMove = reassignmentHistory.find(move => move.source.sessionId === tool.sessionId);
        const source = historicalMove?.source;
        const targetEmployeeId = source?.employeeId ?? (session.employeeId || employeeId);
        if (!targetEmployeeId) {
          return;
        }
        const fetchToolWindow = (limit: number, offset: number, full: boolean) =>
          getRuntimeAPI().getChat(
            source?.sessionId ?? session.id,
            targetEmployeeId,
            {
              includeMessages: false,
              includeToolExecutions: true,
              compactHistory: !full,
              includeFullToolData: full,
              toolExecutionLimit: limit,
              toolExecutionOffset: offset,
              historyHandoffId: historicalMove?.id,
            },
            source?.deviceId ?? deviceId,
            source ? { revalidateAuthorization: true } : undefined
          );

        let fetchedConversation: unknown = null;
        if (offset !== null) {
          const result = await fetchToolWindow(1, offset, true);
          if (result.success && result.conversation) {
            fetchedConversation = result.conversation;
          }
        }

        let hydratedTool = extractToolFromConversation(fetchedConversation);
        if (!hydratedTool || !hasFullToolDataHydrated(hydratedTool)) {
          const fallback = await fetchToolWindow(TOOL_DETAIL_FULL_DATA_SCAN_LIMIT, 0, false);
          const summaries = fallback.conversation?.toolExecutions ?? [];
          const index = summaries.findIndex(candidate =>
            typeof candidate.id === 'string' && candidate.id.trim() === toolExecutionId
          );
          if (fallback.success && index >= 0) {
            const result = await fetchToolWindow(1, summaries.length - 1 - index, true);
            hydratedTool = result.success ? extractToolFromConversation(result.conversation) : null;
          }
        }

        if (!hydratedTool || !hasFullToolDataHydrated(hydratedTool)) {
          return;
        }

        const detailTool = {
          ...hydratedTool,
          metadata: {
            ...hydratedTool.metadata,
            // A single-record fetch omits the native actions grouped in the timeline.
            nativeActionExecutions:
              tool.metadata?.nativeActionExecutions ?? hydratedTool.metadata?.nativeActionExecutions,
          },
          result: hydratedTool.fullToolData?.response ?? hydratedTool.result,
        };
        setSelectedTool(prev =>
          prev && typeof prev.id === 'string' && prev.id.trim() === toolExecutionId
            ? {
                ...detailTool,
                metadata: {
                  ...prev.metadata,
                  ...detailTool.metadata,
                  // Hydration can finish after newer native receipts reached the dialog.
                  nativeActionExecutions: [...new Map([
                    ...getNativeActionExecutions(detailTool),
                    ...getNativeActionExecutions(prev),
                  ].map(child => [child.id, child])).values()],
                },
              }
            : prev
        );
      } catch (error) {
        console.warn('[TextChatTimeline] Failed to hydrate tool detail full payload:', error);
      } finally {
        delete fullToolHydrationInflightRef.current[toolExecutionId];
      }
    },
    [employeeId, deviceId, resolveToolExecutionOffset, reassignmentHistory, session.employeeId, session.id]
  );

  const handleToolBadgeClick = useCallback(
    (tool: ToolExecutionRecord) => {
      trackTimelineEvent('chat_tool_badge_clicked', {
        tool_id: tool.toolId ?? tool.toolName ?? undefined,
        tool_name: tool.toolName ?? undefined,
      });
      const hasActivePendingApproval = pendingApproval?.status === 'pending';
      // Older requests can still be pending after the original call ended.
      // Never route their details to a different execution's decision buttons.
      const isClickedPendingTool =
        Boolean(tool.id) &&
        tool.id === pendingApproval?.id &&
        pendingApproval?.sessionId === session.id;
      if (hasActivePendingApproval && isClickedPendingTool &&
          (typeof tool.sessionId !== 'string' || tool.sessionId === session.id)) {
        setSelectedTool(null);
        onReviewPendingApproval();
        return;
      }
      setSelectedTool(tool);
      if (!hasFullToolDataHydrated(tool)) {
        void hydrateToolDetailExecution(tool);
      }
    },
    [
      hydrateToolDetailExecution,
      onReviewPendingApproval,
      pendingApproval?.id,
      pendingApproval?.sessionId,
      pendingApproval?.status,
      session.id,
      trackTimelineEvent,
    ]
  );

  useEffect(() => {
    const isOpen = Boolean(selectedTool);
    if (isOpen && selectedTool && !toolDetailOpenRef.current) {
      trackTimelineEvent('chat_tool_detail_dialog_opened', {
        tool_id: selectedTool.toolId ?? selectedTool.toolName ?? undefined,
        tool_name: selectedTool.toolName ?? undefined,
      });
    } else if (!isOpen && toolDetailOpenRef.current) {
      trackTimelineEvent('chat_tool_detail_dialog_closed');
    }
    toolDetailOpenRef.current = isOpen;
  }, [selectedTool, trackTimelineEvent]);

  const cancelSmoothTimelineScroll = useCallback(() => {
    if (smoothScrollFrameRef.current !== null) {
      cancelAnimationFrame(smoothScrollFrameRef.current);
      smoothScrollFrameRef.current = null;
    }
  }, []);
  const pauseTimelineFollowing = useCallback(() => {
    cancelSmoothTimelineScroll();
    isAtBottomRef.current = false;
    setIsAtBottom(false);
  }, [cancelSmoothTimelineScroll]);
  const scrollToTimelineEnd = useCallback(
    (behavior: 'smooth' | 'auto' = 'smooth') => {
      const container = scrollContainerRef.current;
      if (!container) return;
      if (timelineContentRef.current) timelineContentRef.current.style.minHeight = '';
      if (behavior === 'auto') cancelSmoothTimelineScroll();
      if (isTimelineAtBottom(container.scrollHeight, container.scrollTop, container.clientHeight)) {
        return;
      }
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (behavior === 'auto' || reducedMotion) {
        cancelSmoothTimelineScroll();
        container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
        return;
      }
      // Retarget the same animation as previews resize instead of restarting it or
      // snapping to the end midway through the transition.
      if (smoothScrollFrameRef.current !== null) return;
      const startTop = container.scrollTop;
      const start = performance.now();
      const step = (now: number) => {
        const progress = Math.min(1, Math.max(0, (now - start) / 320));
        const eased = 1 - Math.pow(1 - progress, 3);
        const targetTop = Math.max(0, container.scrollHeight - container.clientHeight);
        container.scrollTop = startTop + (targetTop - startTop) * eased;
        if (progress < 1) {
          smoothScrollFrameRef.current = requestAnimationFrame(step);
        } else {
          smoothScrollFrameRef.current = null;
          isAtBottomRef.current = true;
          setIsAtBottom(true);
        }
      };
      smoothScrollFrameRef.current = requestAnimationFrame(step);
    },
    [cancelSmoothTimelineScroll]
  );

  const liveActivity = useMemo(
    () => [
      ...(session.messages ?? []).map((message, index) => ({
        key: `message:${(message.role === 'user' && userClientId(message.clientMessageId, message.metadata?.clientMessageId)) ||
          (message.id ?? message.clientMessageId ?? `${message.role}:${toTimestampValue(message.timestamp) ?? index}`)}`,
        timestamp: toTimestampValue(message.timestamp) ?? 0,
      })),
      ...stableToolExecutions.map((tool, index) => ({
        key: `tool:${resolveToolExecutionKey(tool, `activity-${index}`)}`,
        timestamp: resolveToolTimelineTimestamp(tool),
      })),
    ],
    [session.messages, stableToolExecutions]
  );
  useTimelineActivityFollow({
    sessionId: session.id,
    activity: liveActivity,
    loadingHistory: effectiveLoadingOlderHistory,
    historyRestoreRef: olderHistoryRestoreRef,
    atBottomRef: isAtBottomRef,
    scrollFrameRef: smoothScrollFrameRef,
    scrollToEnd: scrollToTimelineEnd,
  });

  useEffect(() => cancelSmoothTimelineScroll, [cancelSmoothTimelineScroll, session.id]);

  const hasTimelineItems = displayItems.length > 0;
  const didInitialScrollRef = useRef(false);
  const initialViewportReadyRef = useRef(false);
  const takeTimelineViewportControl = () => {
    didInitialScrollRef.current = true;
    initialViewportReadyRef.current = true;
  };

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const scrollSessionId = session.id || sessionId;
    return () => {
      // StrictMode can clean up before the initial viewport has been measured.
      // Never replace a retained reading position with that temporary layout.
      if (container && scrollSessionId && initialViewportReadyRef.current) {
        timelineScrollRestoration.save(
          scrollSessionId,
          container.scrollTop,
          container.scrollHeight,
          container.clientHeight,
          isAtBottomRef.current
        );
      }
    };
  }, [session.id, sessionId]);

  useEffect(() => {
    didInitialScrollRef.current = false;
    initialViewportReadyRef.current = false;
    olderHistoryRestoreRef.current = null;
    if (timelineContentRef.current) timelineContentRef.current.style.minHeight = '';
    const followsEnd = timelineScrollRestoration.followsEnd(session.id || sessionId || '');
    isAtBottomRef.current = followsEnd;
    setIsAtBottom(followsEnd);
  }, [session.id, sessionId]);

  useEffect(() => {
    if (!hasTimelineItems || !scrollContainerRef.current) {
      return;
    }

    if (didInitialScrollRef.current) {
      return;
    }

    didInitialScrollRef.current = true;

    const frameIds: number[] = [];
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const markInitialViewportReady = () => {
      const container = scrollContainerRef.current;
      if (container) {
        initialViewportReadyRef.current = true;
        const atBottom = isTimelineAtBottom(
          container.scrollHeight,
          container.scrollTop,
          container.clientHeight
        );
        isAtBottomRef.current = atBottom;
        setIsAtBottom(atBottom);
      }
    };

    const restoreInitialViewport = () => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const restoredTop = timelineScrollRestoration.read(
        session.id || sessionId || '',
        container.scrollHeight,
        container.clientHeight
      );
      if (restoredTop === null) scrollToTimelineEnd('auto');
      else container.scrollTop = restoredTop;
    };

    const scheduleScroll = (remainingFrames: number) => {
      const frameId = requestAnimationFrame(() => {
        if (!scrollContainerRef.current || initialViewportReadyRef.current) {
          return;
        }

        restoreInitialViewport();

        if (remainingFrames <= 0) {
          markInitialViewportReady();
          return;
        }

        scheduleScroll(remainingFrames - 1);
      });

      frameIds.push(frameId);
    };

    // Run twice to catch late layout/measurement updates from streaming content
    scheduleScroll(2);

    // Fallback guard in case rAF is throttled (hidden tab, reduced motion, etc.)
    // Once the frames have finished, the reader owns the viewport: re-applying
    // the restoration here pulled a reader who had just scrolled back to the end.
    timeoutHandle = setTimeout(() => {
      if (!scrollContainerRef.current || initialViewportReadyRef.current) {
        return;
      }
      restoreInitialViewport();
      markInitialViewportReady();
    }, 120);

    return () => {
      frameIds.forEach(id => cancelAnimationFrame(id));
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
      // A session/content reset can still cancel before the first measurement.
      // Leave that attempt available for the next effect instead of retaining
      // scrollTop=0 as though restoration had completed.
      if (!initialViewportReadyRef.current) didInitialScrollRef.current = false;
    };
  // Incoming rows must not cancel the initial frames after the attempt has
  // been claimed. That left fast-streaming mobile chats at scrollTop=0.
  }, [hasTimelineItems, scrollToTimelineEnd, session.id, sessionId]);

  useLayoutEffect(() => {
    const restoreState = olderHistoryRestoreRef.current;
    const container = scrollContainerRef.current;
    if (!restoreState?.pending || !container) return;
    if (olderHistoryLoadFailed) {
      olderHistoryRestoreRef.current = null;
      return;
    }
    const firstEntryKey =
      container.querySelector<HTMLElement>('[data-timeline-entry-key]')?.dataset.timelineEntryKey ??
      null;
    if (firstEntryKey === restoreState.firstEntryKey) return;

    const heightDelta = container.scrollHeight - restoreState.previousScrollHeight;
    if (restoreState.preserveReceiptPosition) {
      container.scrollTop = restoreState.previousScrollTop;
    } else {
      const anchor = restoreState.anchor;
      const row = anchor && container.querySelector<HTMLElement>(
        `[data-timeline-entry-key="${CSS.escape(anchor.key)}"]`
      );
      if (row && anchor) {
        const offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top;
        const targetTop = container.scrollTop + offset - anchor.offset;
        const content = timelineContentRef.current;
        if (content && targetTop > container.scrollHeight - container.clientHeight) {
          // A short page initially has empty space below the last row. Keep
          // that space when prepending so WebKit can scroll to the old anchor.
          content.style.minHeight = `${Math.ceil(targetTop + container.clientHeight)}px`;
        }
        container.scrollTop = targetTop;
      } else if (heightDelta > 0) {
        container.scrollTop = restoreState.previousScrollTop + heightDelta;
      }
    }
    olderHistoryRestoreRef.current = null;
  }, [displayItems, olderHistoryLoadFailed, rowWindowVersion]);

  // An explicit send takes the user to the new message even after they scrolled up.
  const previousUserMessageSentCounterRef = useRef(userMessageSentCounter);
  useLayoutEffect(() => {
    const previous = previousUserMessageSentCounterRef.current;
    previousUserMessageSentCounterRef.current = userMessageSentCounter;
    if (!userMessageSentCounter || previous === userMessageSentCounter || !scrollContainerRef.current) return;

    // A deliberate send supersedes a pending history restore. Follow the end
    // before paint, then let the normal resize observer follow the reply.
    olderHistoryRestoreRef.current = null;
    initialViewportReadyRef.current = true;
    didInitialScrollRef.current = true;
    isAtBottomRef.current = true;
    setIsAtBottom(true);
    scrollToTimelineEnd('auto');
    updateJumpToLatestVisibility(scrollContainerRef.current);
  }, [userMessageSentCounter, scrollToTimelineEnd, updateJumpToLatestVisibility]);

  const renderTimelineItem = (
    item: TextChatTimelineItem,
    index: number
  ): React.JSX.Element | null => {
    if (item.type === 'agent-hint') return <AgentHintCard text={item.data.reminderText} />;
    if (item.type === 'task-reassignment') {
      const move = item.data as TaskReassignmentActivity;
      return (
        <div className="px-1 sm:px-3">
          <TaskActivityCard icon={ArrowRightLeft} navigation={null}>
            {reassignmentName(move.source) || 'The previous agent'}{reassignmentModel(move.source)} handed task off to{' '}
            {reassignmentName(move.destination) || 'the receiving agent'}{reassignmentModel(move.destination)}
          </TaskActivityCard>
          {skippedHistoryHandoffIds?.includes(move.id) ? (
            <p className="mt-1 text-xs text-slate-500">
              Some earlier messages from {reassignmentName(move.source) || 'the previous employee'} are unavailable.
            </p>
          ) : null}
        </div>
      );
    }
    const itemSessionId = (item.data as SessionMessage | ToolExecutionRecord)?.sessionId;
    const itemSource = reassignmentHistory.find(move => move.source.sessionId === itemSessionId)?.source;
    const itemAgentName = itemSource ? reassignmentName(itemSource) || 'Previous employee' : agentName;
    if (item.type === 'task-message') {
      const tool = item.data as ToolExecutionRecord;
      return (
        <div className="px-1 sm:px-3" data-task-message-entry>
          <TaskMessagePreview
            args={tool.arguments}
            result={tool.result}
            _meta={resolveToolPreviewMetadata(tool)}
            isError={tool.isError}
          />
        </div>
      );
    }
    if (item.type === 'task-assignment') {
      const tool = item.data as ToolExecutionRecord;
      return (
        <div className="px-1 sm:px-3" data-task-assignment-entry>
          <TaskAssignmentPreview
            args={tool.arguments}
            result={tool.result}
            managerName={itemAgentName ?? undefined}
            _meta={resolveToolPreviewMetadata(tool)}
            isError={tool.isError}
            response={tool.result != null}
          />
        </div>
      );
    }
    const messageData = item.data as AssistantMessageWithChain;
    const isAssistant = messageData?.role === 'assistant';
    const hasToolActivity = Array.isArray(messageData?.tools) && messageData.tools.length > 0;
    const isLatest = Boolean(
      isAssistant &&
      latestAssistantCard &&
      isSameAssistantMessage(
        messageData as AssistantChainMessage,
        latestAssistantCard as AssistantChainMessage
      )
    );
    const isFinalAnswer = isAssistantFinalMessage(messageData as SessionMessage);
    const isActivelyStreaming = isLatest && !isFinalAnswer && isAssistantTurnActive;
    const shouldTruncate =
      getChatCardKind(messageData) === 'thought' &&
      !isActivelyStreaming &&
      !effectiveShowHiddenMessages &&
      !hasToolActivity;
    let followingIndex = index + 1;
    while (followingIndex < displayItems.length && isStandaloneActivityCard(displayItems[followingIndex])) {
      followingIndex += 1;
    }
    const followingItem = displayItems[followingIndex];
    const compactReasoningDurationMs =
      getChatCardKind(messageData) === 'thought' && followingItem
        ? Math.max(0, followingItem.timestamp.getTime() - item.timestamp.getTime())
        : null;
    // Tools used in this activity segment: the chain's own tools, or the
    // session's tool executions inside the segment when the chain has none.
    let compactReasoningToolCount: number | null = null;
    if (compactReasoningDurationMs !== null && followingItem) {
      const chain = messageData.__assistantChain?.length ? messageData.__assistantChain : [messageData];
      const chainTools = chain.reduce(
        (total, entry) => total + (Array.isArray(entry?.tools) ? entry.tools.length : 0), 0);
      const start = item.timestamp.getTime();
      const end = followingItem.timestamp.getTime();
      const segmentTools = chainTools > 0 ? 0 : stableToolExecutions.filter(tool => {
        if (isUserTimelineExecution(tool)) return false;
        const timestamp = resolveToolTimelineTimestamp(tool);
        return Number.isFinite(timestamp) && timestamp >= start && timestamp < end;
      }).length;
      compactReasoningToolCount = Math.max(chainTools, segmentTools);
    }

    return (
      <>
        <MessageItem
          deviceId={itemSource?.deviceId ?? deviceId}
          item={item}
          index={index}
          session={itemSource
            ? { ...session, id: itemSource.sessionId, employeeId: itemSource.employeeId,
                sessionContext: { deviceId: itemSource.deviceId } }
            : session}
          latestAssistantMessage={latestAssistantCard}
          collapsedMessages={collapsedMessages}
          onToggleMessageCollapsed={onToggleMessageCollapsed}
          formatTimestamp={formatTimestamp}
          onToolBadgeClick={handleToolBadgeClick}
          onAssistantCardClick={handleAssistantCardClick}
          isSessionActive={isAssistantTurnActive}
          wasSessionManuallyStopped={wasSessionManuallyStopped}
          truncateToOneLine={shouldTruncate}
          compactReasoningDurationMs={compactReasoningDurationMs}
          compactReasoningToolCount={compactReasoningToolCount}
          agentName={itemAgentName}
          pendingToolApproval={pendingToolApproval}
          approvingToolId={approvingToolId}
          compactSpacing={compactSizing}
        />
      </>
    );
  };

  const handleLoadOlderHistory = useCallback(async () => {
    // Rows already loaded but outside the row window are rebuilt locally: no
    // request, no loading state, and following is left as it is.
    const revealLoadedRows = rowWindowStartRef.current > 0;
    if (revealLoadedRows) {
      if (olderHistoryRestoreRef.current?.pending) return;
    } else {
      if (!effectiveHasOlderHistory || !canRequestOlderHistory ||
          effectiveLoadingOlderHistory || olderHistoryLoadPendingRef.current) return;
      olderHistoryLoadPendingRef.current = true;
      // Loading history expresses reading intent even when the current page fits.
      // Pause before layout effects can follow the newly loaded page's tail.
      didInitialScrollRef.current = true;
      initialViewportReadyRef.current = true;
      pauseTimelineFollowing();
      trackTimelineEvent('chat_history_load_older_clicked');
    }

    const container = scrollContainerRef.current;
    if (container) {
      const top = container.getBoundingClientRect().top;
      const receipts = container.querySelector('[data-employee-task-receipts]');
      const row = Array.from(container.querySelectorAll<HTMLElement>('[data-timeline-entry-key]'))
        .find(entry => entry.getBoundingClientRect().bottom > top);
      const key = row?.dataset.timelineEntryKey;
      olderHistoryRestoreRef.current = {
        previousScrollHeight: container.scrollHeight,
        previousScrollTop: container.scrollTop,
        preserveReceiptPosition: Boolean(receipts && receipts.getBoundingClientRect().bottom > top),
        anchor: row && key ? { key, offset: row.getBoundingClientRect().top - top } : null,
        firstEntryKey:
          container.querySelector<HTMLElement>('[data-timeline-entry-key]')?.dataset
            .timelineEntryKey ?? null,
        pending: true,
      };
    }
    // The fetched page (or the hidden loaded rows) mounts in the same commit
    // the restore effect anchors, so it never paints at the wrong position.
    rowWindowRef.current.reveal = true;
    if (revealLoadedRows) {
      setRowWindowVersion(version => version + 1);
      return;
    }

    if (onLoadOlderHistory) {
      const restoreState = olderHistoryRestoreRef.current;
      try {
        await Promise.resolve(onLoadOlderHistory());
      } finally {
        olderHistoryLoadPendingRef.current = false;
        // A completed request can precede the React commit that inserts its
        // rows. Keep the anchor through that commit, with an expiry for empty pages.
        window.setTimeout(() => {
          if (olderHistoryRestoreRef.current === restoreState) olderHistoryRestoreRef.current = null;
        }, 1500);
      }
      return;
    }
    requestTextTimelineLoadOlderHistory(sessionId);
  }, [
    effectiveHasOlderHistory,
    canRequestOlderHistory,
    effectiveLoadingOlderHistory,
    onLoadOlderHistory,
    requestTextTimelineLoadOlderHistory,
    sessionId,
    trackTimelineEvent,
    pauseTimelineFollowing,
  ]);
  const releaseHistorySpaceAtEnd = () => {
    const container = scrollContainerRef.current;
    if (!container || !timelineContentRef.current?.style.minHeight ||
        !isTimelineAtBottom(container.scrollHeight, container.scrollTop, container.clientHeight)) return;
    isAtBottomRef.current = true;
    setIsAtBottom(true);
    scrollToTimelineEnd('auto');
    updateJumpToLatestVisibility(container);
  };
  // A failed page retries when the reader comes back to the top (scrolling
  // away and back re-triggers the boundary). Wheel and touch input at the top
  // fire repeatedly, so failed retries are spaced out.
  const failedOlderHistoryRetryAtRef = useRef(0);
  const requestOlderHistoryAtStart = useCallback((fromReaderInput = false) => {
    // Tool pages can fill activity groups far below the first message. They
    // leave the boundary visible, so loading on visibility alone drains the
    // whole log. The reader scrolling up at the start asks for the next tool
    // page instead: one page per gesture, with no label to click.
    if (onlyOlderTools && rowWindowStartRef.current === 0 && !fromReaderInput) return;
    if (olderHistoryLoadFailed && rowWindowStartRef.current === 0) {
      if (Date.now() - failedOlderHistoryRetryAtRef.current < OLDER_HISTORY_FAILED_RETRY_SPACING_MS) return;
      failedOlderHistoryRetryAtRef.current = Date.now();
    }
    void handleLoadOlderHistory();
  }, [handleLoadOlderHistory, olderHistoryLoadFailed, onlyOlderTools]);
  const requestOlderHistoryFromReader = useCallback(() => requestOlderHistoryAtStart(true), [requestOlderHistoryAtStart]);
  const requestOlderHistoryRef = useRef(requestOlderHistoryAtStart);
  requestOlderHistoryRef.current = requestOlderHistoryAtStart;
  useEffect(() => {
    const root = scrollContainerRef.current;
    const boundary = olderHistoryBoundaryRef.current;
    const revealsLoadedRows = rowWindowStart > 0;
    if (!root || !boundary || !displayItems.length || !(effectiveHasOlderHistory || revealsLoadedRows) ||
        typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting) || smoothScrollFrameRef.current !== null) return;
      // Let the initial bottom/reading-position restoration finish before
      // interpreting a transient top-of-list intersection as a request.
      if (!initialViewportReadyRef.current && root.scrollHeight > root.clientHeight) return;
      if (!revealsLoadedRows && (!initialViewportReadyRef.current || isAtBottomRef.current)) return;
      requestOlderHistoryRef.current();
    }, { root, rootMargin: `${revealsLoadedRows ? TIMELINE_ROW_REVEAL_TRIGGER_PX : TIMELINE_OLDER_HISTORY_TRIGGER_PX}px 0px 0px` });
    // A page can leave the boundary visible (for example above task receipts).
    // Observe it again when a page advances, including pages containing only
    // hidden/overlapping tools, without requiring another wheel/touch gesture.
    observer.observe(boundary);
    return () => observer.disconnect();
  }, [effectiveHasOlderHistory, displayItems.length, session.id, rowWindowStart,
    session.sessionContext?.nextMessageCursor, session.sessionContext?.nextMessageOffset,
    session.sessionContext?.nextToolExecutionOffset, olderHistoryVersion]);
  // Fetch the next older page in the background while loaded rows remain above
  // the window, so scrolling up reveals rows that are already here instead of
  // stopping at a loading row. Fetched pages prepend above the window's start
  // key, so nothing visible moves. Mount-all mode (a restored mid-history
  // position) keeps the anchored on-demand load instead.
  useEffect(() => {
    if (onlyOlderTools || !effectiveHasOlderHistory || effectiveLoadingOlderHistory || olderHistoryLoadFailed ||
        !canRequestOlderHistory || !displayItems.length || rowWindowStart >= TIMELINE_ROW_WINDOW) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState === 'hidden' || !initialViewportReadyRef.current ||
          rowWindowRef.current.mountAll || olderHistoryLoadPendingRef.current ||
          olderHistoryRestoreRef.current?.pending || !scrollContainerRef.current?.clientHeight) return;
      if (!onLoadOlderHistory) {
        requestTextTimelineLoadOlderHistory(sessionId);
        return;
      }
      olderHistoryLoadPendingRef.current = true;
      void Promise.resolve(onLoadOlderHistory()).catch(() => undefined).finally(() => {
        olderHistoryLoadPendingRef.current = false;
      });
    }, TIMELINE_OLDER_HISTORY_PREFETCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [onlyOlderTools, effectiveHasOlderHistory, effectiveLoadingOlderHistory, olderHistoryLoadFailed, canRequestOlderHistory,
    displayItems.length, rowWindowStart, onLoadOlderHistory, requestTextTimelineLoadOlderHistory, sessionId]);

  const handleStreamPreviewOpen = useCallback(
    (streamId: string, frameTimestamp?: number | null) => {
      if (!streamId) {
        return;
      }
      if (onLiveStreamPreviewOpen) {
        onLiveStreamPreviewOpen(streamId, frameTimestamp);
        return;
      }
      triggerStreamClick(sessionId, streamId);
    },
    [onLiveStreamPreviewOpen, sessionId, triggerStreamClick]
  );
  const handleOpenTodoDialog = useCallback(() => {
    if (onOpenTodoDialog) {
      onOpenTodoDialog();
      return;
    }
    requestTextTimelineTodoDialogOpen(sessionId);
  }, [onOpenTodoDialog, requestTextTimelineTodoDialogOpen, sessionId]);

  const attachScrollContainer = useCallback(
    (node: HTMLDivElement | null) => {
      if (scrollContainerRef.current === node) {
        return;
      }

      if (scrollContainerRef.current && updateIsAtBottomRef.current) {
        scrollContainerRef.current.removeEventListener('scroll', updateIsAtBottomRef.current);
      }

      scrollContainerRef.current = node;

      if (!node) {
        return;
      }

      // A refresh or reconnect that briefly empties the timeline swaps in the
      // empty state and remounts this container at scrollTop 0. The initial
      // restoration has already run for this session, so restore the reader's
      // last position here instead of leaving them at the top.
      if (initialViewportReadyRef.current) {
        const restoredTop = timelineScrollRestoration.read(
          session.id || sessionId || '',
          node.scrollHeight,
          node.clientHeight
        );
        if (restoredTop !== null) node.scrollTop = restoredTop;
      }

      let previousScrollTop = node.scrollTop;
      const updateScrollState = () => {
        const currentScrollTop = node.scrollTop;
        const restoreState = olderHistoryRestoreRef.current;
        if (restoreState?.pending && currentScrollTop !== restoreState.previousScrollTop) {
          const top = node.getBoundingClientRect().top;
          const rows = Array.from(node.querySelectorAll<HTMLElement>('[data-timeline-entry-key]'));
          if ((rows[0]?.dataset.timelineEntryKey ?? null) === restoreState.firstEntryKey) {
            const row = rows.find(entry => entry.getBoundingClientRect().bottom > top);
            const key = row?.dataset.timelineEntryKey;
            const receipts = node.querySelector('[data-employee-task-receipts]');
            restoreState.anchor = row && key ? { key, offset: row.getBoundingClientRect().top - top } : null;
            restoreState.preserveReceiptPosition = Boolean(receipts && receipts.getBoundingClientRect().bottom > top);
            restoreState.previousScrollTop = currentScrollTop;
            restoreState.previousScrollHeight = node.scrollHeight;
          }
        }
        const scrollTowardOlder =
          initialViewportReadyRef.current &&
          currentScrollTop < previousScrollTop &&
          currentScrollTop <= TIMELINE_OLDER_HISTORY_TRIGGER_PX &&
          smoothScrollFrameRef.current === null &&
          !olderHistoryRestoreRef.current?.pending;
        updateJumpToLatestVisibility(node);
        // Minimized panes may have zero-height layout by the time they unmount.
        // Retain the last visible position as well as the cleanup snapshot.
        if (initialViewportReadyRef.current) {
          timelineScrollRestoration.save(
            session.id || sessionId || '',
            currentScrollTop,
            node.scrollHeight,
            node.clientHeight,
            isAtBottomRef.current
          );
        }
        const nextFollowing = !timelineContentRef.current?.style.minHeight && resolveTimelineFollowing(
          isAtBottomRef.current,
          currentScrollTop,
          previousScrollTop,
          node.scrollHeight,
          node.clientHeight,
          smoothScrollFrameRef.current !== null || Boolean(olderHistoryRestoreRef.current?.pending)
        );
        previousScrollTop = currentScrollTop;
        if (isAtBottomRef.current !== nextFollowing) {
          isAtBottomRef.current = nextFollowing;
          setIsAtBottom(nextFollowing);
          if (!nextFollowing) cancelSmoothTimelineScroll();
        }
        if (scrollTowardOlder) requestOlderHistoryRef.current(true);
      };

      updateIsAtBottomRef.current = updateScrollState;
      node.addEventListener('scroll', updateScrollState, { passive: true });

      requestAnimationFrame(() => {
        updateScrollState();
      });
    },
    [session.id, sessionId, cancelSmoothTimelineScroll, updateJumpToLatestVisibility]
  );

  useEffect(() => {
    return () => {
      if (scrollContainerRef.current && updateIsAtBottomRef.current) {
        scrollContainerRef.current.removeEventListener('scroll', updateIsAtBottomRef.current);
      }
      if (contentResizeFrameRef.current !== null) {
        cancelAnimationFrame(contentResizeFrameRef.current);
        contentResizeFrameRef.current = null;
      }
    };
  }, []);

  useTimelineEntryMotion(timelineContentRef, session.id, timelineKeys);

  const renderedItems = useMemo(() => {
    const rows = [];
    for (let index = rowWindowStart; index < displayItems.length; index++) {
      rows.push({ key: timelineKeys[index], content: renderTimelineItem(displayItems[index], index) });
    }
    return rows;
  }, [displayItems, renderTimelineItem, rowWindowStart, timelineKeys]);

  const hidePrewarmStreaming =
    !effectiveShowHiddenMessages &&
    session.sessionContext?.hiddenUntilUserMessage === true &&
    !hasVisibleUserMessage;

  // Check if we have meaningful streaming text to display
  const lastUserIndex = displayItems.reduce<number>(
    (lastIndex, item, index) => (isTimelineUserPrompt(item) ? index : lastIndex),
    -1
  );
  const lastAssistantIndex = displayItems.reduce<number>(
    (lastIndex, item, index) =>
      item.type === 'message' && item.data?.role === 'assistant' && !isStandaloneActivityCard(item)
        ? index
        : lastIndex,
    -1
  );
  const hasAssistantAfterLastUser = lastAssistantIndex > lastUserIndex;
  const shouldSuppressStreamingPreview =
    hasAssistantAfterLastUser && !effectiveIsStreamingTextSyntheticFiller;
  const hasStreamingText = Boolean(
    effectiveStreamingText &&
    effectiveStreamingText.trim().length > 0 &&
    !effectiveStreamingText.trim().startsWith('{') &&
    !effectiveStreamingText.trim().startsWith('[') &&
    !hidePrewarmStreaming &&
    !shouldSuppressStreamingPreview
  );

  // Strip TTS formatting and substitute knowledge variables for clean display
  const cleanStreamingText = effectiveStreamingText
    ? stripAllTTSFormatting(effectiveStreamingText, userInfoForSubstitution)
    : '';

  const latestRenderedAssistantMessage = useMemo(() => {
    for (let i = displayItems.length - 1; i >= 0; i -= 1) {
      const item = displayItems[i];
      if (item.type === 'message' && item.data?.role === 'assistant' && !isStandaloneActivityCard(item)) {
        return item.data as AssistantChainMessage;
      }
    }
    return null;
  }, [displayItems]);
  const shouldHideSyntheticStreamingPreview =
    effectiveIsStreamingTextSyntheticFiller && hasAssistantAfterLastUser;
  const streamingPreviewVisible = Boolean(
    hasStreamingText && cleanStreamingText && !shouldHideSyntheticStreamingPreview
  );

  // Keep hook order stable across empty/non-empty timeline renders.
  useLayoutEffect(() => {
    if (!scrollContainerRef.current || !isAtBottomRef.current || effectiveLoadingOlderHistory) {
      return;
    }
    if (!displayItems.length && !streamingPreviewVisible) {
      return;
    }

    scrollToTimelineEnd('auto');
  }, [
    cleanStreamingText.length,
    displayItems.length,
    isAtBottom,
    isStreaming,
    effectiveLoadingOlderHistory,
    scrollToTimelineEnd,
    streamingPreviewVisible,
  ]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const content = timelineContentRef.current;
    if (!container || !content || typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(() => {
      updateJumpToLatestVisibility(container);
      if (
        !isAtBottomRef.current ||
        effectiveLoadingOlderHistory ||
        olderHistoryRestoreRef.current?.pending
      ) {
        return;
      }
      if (contentResizeFrameRef.current !== null) {
        return;
      }
      contentResizeFrameRef.current = requestAnimationFrame(() => {
        contentResizeFrameRef.current = null;
        if (
          !scrollContainerRef.current ||
          !isAtBottomRef.current ||
          effectiveLoadingOlderHistory ||
          olderHistoryRestoreRef.current?.pending
        ) {
          return;
        }
        scrollToTimelineEnd('auto');
      });
    });

    observer.observe(content);
    observer.observe(container);
    return () => {
      observer.disconnect();
      if (contentResizeFrameRef.current !== null) {
        cancelAnimationFrame(contentResizeFrameRef.current);
        contentResizeFrameRef.current = null;
      }
    };
  }, [
    session.id,
    hasTimelineItems,
    effectiveLoadingOlderHistory,
    isStreaming,
    scrollToTimelineEnd,
    streamingPreviewVisible,
    updateJumpToLatestVisibility,
  ]);
  const latestRenderedAssistantKey = useMemo(() => {
    if (!latestRenderedAssistantMessage) {
      return null;
    }
    return buildAssistantMessageKey(latestRenderedAssistantMessage);
  }, [latestRenderedAssistantMessage]);
  useEffect(() => {
    if (!latestRenderedAssistantMessage || !latestRenderedAssistantKey) {
      return;
    }
    if (lastRenderedAssistantKeyRef.current === latestRenderedAssistantKey) {
      return;
    }
    lastRenderedAssistantKeyRef.current = latestRenderedAssistantKey;

    const messageType = isAssistantFinalMessage(latestRenderedAssistantMessage as SessionMessage)
      ? 'final'
      : 'thought';
    const toolCount = Array.isArray(latestRenderedAssistantMessage.tools)
      ? latestRenderedAssistantMessage.tools.length
      : 0;

    trackTimelineEvent('chat_response_message_rendered', {
      message_type: messageType,
      tool_count: toolCount,
      is_final: messageType === 'final' ? 1 : 0,
    });
  }, [latestRenderedAssistantKey, latestRenderedAssistantMessage, trackTimelineEvent]);

  useEffect(() => {
    if (streamingPreviewVisible && !streamingPreviewVisibleRef.current) {
      trackTimelineEvent('chat_response_streaming_preview_visible');
    }
    streamingPreviewVisibleRef.current = streamingPreviewVisible;
  }, [streamingPreviewVisible, trackTimelineEvent]);

  const finalReply = hasAssistantAfterLastUser && !streamingPreviewVisible &&
    latestRenderedAssistantMessage && isAssistantFinalMessage(latestRenderedAssistantMessage as SessionMessage)
    ? latestRenderedAssistantMessage : null;
  const userActionCardElement = (
    <>
      <ReplyAnnouncement
        sessionId={session.id || sessionId}
        visible={isDialogOpen !== false}
        messageKey={latestRenderedAssistantKey}
        timestamp={finalReply ? toTimestampValue(finalReply.timestamp) : null}
        finalText={finalReply ? resolveContentText(finalReply.content).trim() : ''}
        author={derivedAgentName}
      />
    {pendingNativeInput && pendingNativeRequest && !canReplyToNativeInput(pendingNativeRequest) ? (
        <div className={`mt-2 w-full max-w-md ${timelineMessagePaddingClass}`}>
          <NativeUserInputCard key={pendingNativeInput.id}
            request={pendingNativeRequest}
            answerInPlace={!canReplyToNativeInput(pendingNativeRequest)}
            onAnswer={answers => submitNativeInputAnswer(pendingNativeInput, answers, deviceId ?? null)} />
        </div>
      ) : null}
    {pendingApprovalCard && isNativeApprovalPausedAction(pendingApproval) ? (
      <div className={`mt-2 w-full max-w-md ${timelineMessagePaddingClass}`} data-testid="tool-approval-card">
        {pendingApprovalCard}
      </div>
    ) : null}
    <UserActionChatDialogArea
      className={timelineMessagePaddingClass}
      approvalPending={isNativeApprovalPausedAction(pendingToolApproval) && pendingToolApproval.status === 'pending'}
      approval={
        !pendingApprovalCard && isNativeApprovalPausedAction(pendingApproval)
          ? {
              title: t('chat.timeline.toolApprovalPending'),
              description: t('chat.timeline.reviewRequestApproveReject'),
              reviewLabel: t('chat.timeline.review'),
              reviewTestId: 'tool-approval-review-button',
              testId: 'tool-approval-banner',
              onReview: onReviewPendingApproval,
            }
          : null
      }
      taskAction={taskActionCard}
    />
    </>
  );

  const showFollowUpHelper = Boolean(followUpHelperText);
  const taskReviewSlot = taskReviewCard && (
    <>
      {reviewTaskCompletionItem ? renderTimelineItem(reviewTaskCompletionItem, displayItems.length) : null}
      <div className={`mt-2 w-full min-w-0 ${timelineMessagePaddingClass}`}>{taskReviewCard}</div>
    </>
  );
  const followUpSuggestionsSlot = followUpSuggestionsRef ? (
    <>
      {showFollowUpHelper ? <p className={`mt-2 text-xs text-slate-400 ${timelineMessagePaddingClass}`}>{followUpHelperText}</p> : null}
      <div ref={followUpSuggestionsRef} className={`mt-2 w-full min-w-0 empty:hidden ${timelineMessagePaddingClass}`} />
    </>
  ) : null;

  if (displayItems.length === 0) {
    const shouldShowConversationLoadingState =
      conversationLoading &&
      !(effectiveShowExampleChipsInEmptyState && trimmedExamplePhrases.length > 0);

    // Use swipeable mode for compact/narrow layouts and whenever more than one page exists.
    const useSwipeableCarousel = shouldUseSwipeableCarousel;

    return (
      <div
        className={`flex w-full flex-1 min-h-0 flex-col items-start justify-start ${timelineEmptyStatePaddingClass} text-left text-slate-300 overflow-y-auto`}
      >
        <div className={`flex flex-col items-start ${timelineEmptyStateGapClass} my-auto w-full`}>
          {prewarmGreeting && !shouldHidePrewarmGreeting && !shouldShowConversationLoadingState ? (
            <div className={`w-full max-w-2xl mx-auto ${timelineEmptyStateInnerPaddingClass}`}>
              <div className="rounded-2xl border border-slate-800/70 bg-slate-900/80 px-4 py-3 text-sm text-slate-100 shadow-[0_18px_42px_rgba(15,23,42,0.55)]">
                {prewarmGreeting}
              </div>
            </div>
          ) : null}
          {effectiveShowExampleChipsInEmptyState &&
          !shouldShowConversationLoadingState &&
          !showStreamingBanner &&
          trimmedExamplePhrases.length > 0 ? (
            <div
              ref={exampleCarouselContainerRef}
              className={`w-full max-w-2xl mx-auto ${timelineEmptyStateInnerPaddingClass}`}
            >
              {useSwipeableCarousel ? (
                /* Swipeable horizontal carousel with dots - used when narrow or compact */
                /* Each "page" shows 2 phrases stacked vertically (rows) */
                <>
                  <div
                    ref={compactCarouselRef}
                    className="flex w-full gap-4 overflow-x-auto px-1 pt-1 pb-0 [contain:content] snap-x snap-mandatory scroll-smooth scrollbar-hide"
                    role="group"
                    aria-label={t('chat.timeline.examplePhrasesCarousel')}
                  >
                    {Array.from({ length: swipeablePageCount }, (_, pageIndex) => {
                      const startIdx = pageIndex * 2;
                      const pageItems = trimmedExamplePhrases.slice(startIdx, startIdx + 2);
                      return (
                        <div
                          key={pageIndex}
                          className="flex w-full shrink-0 snap-center flex-col gap-2"
                        >
                          {pageItems.map((phrase, idx) => (
                            <button
                              key={`${startIdx + idx}-${phrase}`}
                              type="button"
                              onClick={() => handlePhraseSelect(phrase)}
                              className="w-full rounded-lg border border-[var(--aglit-divider)] bg-[var(--aglit-surface-raised)] px-4 py-2 text-sm font-medium text-[var(--aglit-ink)] transition-colors hover:bg-[var(--aglit-new-chat-stage)] whitespace-normal break-words text-left"
                            >
                              <span className="block overflow-hidden [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical]">
                                "{phrase}"
                              </span>
                            </button>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                  <div className="mt-1 sticky bottom-0 z-10 flex flex-col items-center gap-0.5 py-0.5">
                    {swipeablePageCount > 1 ? (
                      <div
                        className="flex items-center gap-1.5"
                        role="tablist"
                        aria-label={t('chat.timeline.carouselIndicators')}
                      >
                        {Array.from({ length: swipeablePageCount }, (_, index) => (
                          <span
                            key={index}
                            role="tab"
                            aria-selected={index === compactCarouselPageIndex}
                            className={`h-1.5 w-1.5 rounded-full transition-all duration-200 ${
                              index === compactCarouselPageIndex
                                ? 'bg-[var(--aglit-ink)] w-2 h-2'
                                : 'bg-[var(--aglit-muted-ink)] opacity-40'
                            }`}
                          />
                        ))}
                      </div>
                    ) : null}
                  </div>
                </>
              ) : (
                /* Default vertical layout with arrow buttons - used when wide enough */
                <div className="flex w-full items-center justify-center gap-3">
                  {trimmedExamplePhrases.length > visibleExampleCount ? (
                    <button
                      type="button"
                      onClick={handleExamplePrev}
                      disabled={!canStepPrev}
                      aria-disabled={!canStepPrev}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--aglit-divider)] bg-[var(--aglit-surface-raised)] text-[var(--aglit-ink)] transition-colors hover:bg-[var(--aglit-new-chat-stage)] disabled:cursor-not-allowed disabled:opacity-40"
                      aria-label={t('chat.timeline.previousExamplePhrases')}
                    >
                      <ChevronLeft className="h-4 w-4" />
                    </button>
                  ) : null}

                  <div className="flex flex-1 flex-col items-center gap-2">
                    {visibleExamplePhrases.map(({ phrase, key }) =>
                      phrase ? (
                        <button
                          key={key}
                          type="button"
                          onClick={() => handlePhraseSelect(phrase)}
                          className="w-full rounded-lg border border-[var(--aglit-divider)] bg-[var(--aglit-surface-raised)] px-4 py-2 text-sm font-medium text-[var(--aglit-ink)] transition-colors hover:bg-[var(--aglit-new-chat-stage)] whitespace-normal break-words"
                        >
                          <span className="block overflow-hidden text-left [display:-webkit-box] [-webkit-line-clamp:3] [-webkit-box-orient:vertical]">
                            "{phrase}"
                          </span>
                        </button>
                      ) : (
                        <span
                          key={key}
                          className="invisible w-full rounded-lg border border-transparent px-4 py-2"
                          aria-hidden="true"
                        />
                      )
                    )}
                  </div>

                  {trimmedExamplePhrases.length > visibleExampleCount ? (
                    <button
                      type="button"
                      onClick={handleExampleNext}
                      disabled={!canStepNext}
                      aria-disabled={!canStepNext}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--aglit-divider)] bg-[var(--aglit-surface-raised)] text-[var(--aglit-ink)] transition-colors hover:bg-[var(--aglit-new-chat-stage)] disabled:cursor-not-allowed disabled:opacity-40"
                      aria-label={t('chat.timeline.nextExamplePhrases')}
                    >
                      <ChevronRight className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          ) : null}
          {taskTriggerBanner ? (
            <div className={`mt-4 flex w-full justify-start ${timelineMessagePaddingClass}`}>
              <div className="w-full max-w-[720px]">{taskTriggerBanner}</div>
            </div>
          ) : null}
          {userActionCardElement}
        </div>
        {taskReviewSlot}
        {followUpSuggestionsSlot}
      </div>
    );
  }
  // Streaming text element - styled to match regular assistant messages
  // Keep the latest streamed message readable as its content grows.
  const streamingTextElement = streamingPreviewVisible ? (
    <div className="pb-2 last:pb-0">
      <div className={`flex justify-start ${timelineMessagePaddingClass}`}>
        <ChatCard kind="thought" className={getChatCardBubbleClass('thought')}>
          <div className="relative z-10">
            <div data-message-sender-row="" className="mb-2 flex items-center gap-2 text-xs uppercase tracking-wide text-neutral-500">
              <ChatParticipantAvatar name={derivedAgentName} compact />
              <span className="font-semibold text-neutral-700">{derivedAgentName}</span>
              <span data-message-timestamp="" className="text-[11px] text-neutral-400">{formatTimestamp(new Date())}</span>
            </div>
            <div className="relative break-words">
              <div
                className={`${assistantStreamingTextClass} whitespace-pre-wrap break-words text-neutral-600 italic assistant-text-glow transition-opacity duration-100`}
              >
                {cleanStreamingText}
              </div>
            </div>
          </div>
        </ChatCard>
      </div>
    </div>
  ) : null;

  return (
    <Fragment>
    <div className="relative flex min-h-0 w-full min-w-0 flex-1 flex-col">
      <div
        ref={attachScrollContainer}
        tabIndex={-1}
        onPointerDownCapture={() => {
          takeTimelineViewportControl();
          releaseComposerFocusForTimelineSelection();
          cancelSmoothTimelineScroll();
        }}
        onWheelCapture={event => {
          if (event.deltaY > 0) releaseHistorySpaceAtEnd();
          if (event.deltaY !== 0) takeTimelineViewportControl();
          handleTimelineScrollInput(
            scrollContainerRef.current,
            timelineWheelDeltaPixels(
              event.deltaY,
              event.deltaMode,
              event.currentTarget.clientHeight
            ),
            cancelSmoothTimelineScroll,
            pauseTimelineFollowing,
            requestOlderHistoryFromReader
          );
        }}
        onKeyDownCapture={event => {
          if (event.target === event.currentTarget &&
              ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
            takeTimelineViewportControl();
            if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) {
              handleTimelineScrollInput(scrollContainerRef.current, -1, cancelSmoothTimelineScroll,
                pauseTimelineFollowing, requestOlderHistoryFromReader);
            }
          }
        }}
        onTouchStartCapture={event => {
          timelineTouchYRef.current = event.touches[0]?.clientY ?? null;
          cancelSmoothTimelineScroll();
        }}
        onTouchMoveCapture={event => {
          const y = event.touches[0]?.clientY;
          if (
            y !== undefined &&
            timelineTouchYRef.current !== null &&
            y > timelineTouchYRef.current
          ) {
            takeTimelineViewportControl();
            handleTimelineScrollInput(
              scrollContainerRef.current,
              timelineTouchYRef.current - y,
              cancelSmoothTimelineScroll,
              pauseTimelineFollowing,
              requestOlderHistoryFromReader
            );
          }
          if (y !== undefined && timelineTouchYRef.current !== null && y < timelineTouchYRef.current) {
            releaseHistorySpaceAtEnd();
          }
          timelineTouchYRef.current = y ?? null;
        }}
        className="session-timeline-virtuoso flex-1 min-h-0 w-full select-text overflow-y-auto"
        style={
          {
            maskImage: canJumpToLatest
              ? 'linear-gradient(to bottom, black calc(100% - 42px), transparent)'
              : undefined,
            WebkitAppRegion: 'no-drag',
            WebkitUserSelect: 'text',
            userSelect: 'text',
          } as React.CSSProperties & { WebkitAppRegion: string }
        }
      >
        <div
          ref={timelineContentRef}
          className={`flex flex-col min-h-full ${timelineConversationPaddingClass}`}
        >
          {rowWindowStart > 0 ? (
            // Loaded rows outside the window: an empty boundary, never a loading label.
            <div ref={olderHistoryBoundaryRef} aria-hidden="true" className="h-px w-full" />
          ) : onlyOlderTools && !olderHistoryLoadFailed ? (
            // Earlier tool activity loads as the reader scrolls up: no label, no button.
            <div ref={olderHistoryBoundaryRef} aria-hidden="true" className="h-px w-full" />
          ) : effectiveHasOlderHistory || effectiveLoadingOlderHistory ? (
            <div ref={olderHistoryBoundaryRef} className="flex w-full items-center justify-center gap-1 pb-3">
              {/* One state at a time: loading, or a failure that retries on its own
                  when the reader scrolls back up (the line itself retries on click). */}
              <button
                type="button"
                onClick={() => {
                  void handleLoadOlderHistory();
                }}
                disabled={effectiveLoadingOlderHistory}
                role={olderHistoryLoadFailed && !effectiveLoadingOlderHistory ? 'status' : undefined}
                className="px-2 py-1 text-xs text-slate-400 transition hover:text-slate-200 hover:underline focus-visible:underline disabled:cursor-wait disabled:opacity-70"
              >
                {effectiveLoadingOlderHistory
                  ? olderHistoryReconnectingTo
                    ? `Reconnecting to ${olderHistoryReconnectingTo}…`
                    : onlyOlderTools ? t('chat.timeline.loadingOlderTools') : t('chat.timeline.loadingOlderHistory')
                  : olderHistoryLoadFailed
                    ? olderHistoryUnavailable
                      ? `Couldn't reach ${olderHistoryUnavailable} for earlier messages. Retry`
                      : `${t('common.error.loadFailed')} ${t('common.action.retry')}`
                    : onlyOlderTools ? t('chat.timeline.loadOlderTools') : t('chat.timeline.loadOlderHistory')}
              </button>
              {olderHistoryLoadFailed && !effectiveLoadingOlderHistory && olderHistoryUnavailable && onSkipOlderHistory ? (
                <button type="button" onClick={onSkipOlderHistory}
                  className="px-2 py-1 text-xs text-slate-400 hover:underline">
                  Skip
                </button>
              ) : null}
            </div>
          ) : null}
          <TimelineRows rows={renderedItems} />
          {streamingTextElement}
          {taskTriggerBanner ? (
            <div className={`mt-4 flex w-full justify-start ${timelineMessagePaddingClass}`}>
              <div className="w-full max-w-[720px]">{taskTriggerBanner}</div>
            </div>
          ) : null}
          {userActionCardElement}
          {taskReviewSlot}
          {followUpSuggestionsSlot}
        </div>
      </div>

      {canJumpToLatest ? (
        <button
          type="button"
          aria-label={t('chat.timeline.jumpToLatest')}
          title={t('chat.timeline.jumpToLatest')}
          onMouseDown={event => event.preventDefault()}
          onClick={event => {
            const container = scrollContainerRef.current;
            if (!container) return;
            olderHistoryRestoreRef.current = null;
            if (event.detail === 0) container.focus({ preventScroll: true });
            isAtBottomRef.current = true;
            setIsAtBottom(true);
            scrollToTimelineEnd('auto');
            updateJumpToLatestVisibility(container);
          }}
          className="absolute inset-x-0 bottom-0.5 z-20 mx-auto inline-flex h-8 w-8 items-center justify-center rounded-full border border-slate-300/70 bg-white/90 text-slate-600 shadow-sm after:absolute after:-inset-1 after:rounded-full hover:bg-white hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 dark:border-slate-600/70 dark:bg-slate-900/90 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        >
          <ArrowDown className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}

      </div>
      {/* Assistant Chain Dialog */}
      {assistantDialogPayload && (
        <AssistantReasoningDialog
          isOpen={true}
          onClose={closeAssistantDialog}
          messages={assistantDialogPayload.messages}
          fallbackToolExecutions={assistantDialogToolExecutions}
          formatTimestamp={formatTimestamp}
          sessionId={session.id ?? sessionId}
          resourceScopeForMessage={sourceId => {
            // Earlier handoff messages still belong to the employee that wrote them.
            if (sourceId && sourceId !== session.id) {
              return reassignmentHistory.find(move => move.source.sessionId === sourceId)?.source;
            }
            return {
              employeeId: session.employeeId,
              sessionId: session.id,
              deviceId: deviceId?.trim() || session.sessionContext?.deviceId,
            };
          }}
          onStreamPreviewClick={handleStreamPreviewOpen}
          onToolClick={handleToolBadgeClick}
          onOpenTodoDialog={handleOpenTodoDialog}
          compact={compactSizing || !isDialogOpen}
          scrollRef={assistantDialogScrollRef}
          timelineClassName={assistantDialogTimelineClass}
          pendingToolApproval={pendingToolApproval}
          approvingToolId={approvingToolId}
        />
      )}

      {/* Tool Detail Dialog */}
      {selectedTool && (
        <ToolDetailDialog
          execution={selectedTool}
          onClose={() => {
            setSelectedTool(null);
          }}
          sessionId={session.id ?? sessionId}
        />
      )}
    </Fragment>
  );
});
