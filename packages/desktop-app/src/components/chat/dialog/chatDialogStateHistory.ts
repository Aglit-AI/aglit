import type {
  LiveStream,
  SessionConversation,
  SessionMessage,
  ToolExecutionRecord,
} from '@aglit-ai/types';
import { asRecord, type StreamEvent, type ToolStreamPayload } from './chatDialogStateText';

const EXECUTING_TOOL_ACTIVE_GRACE_MS = 2 * 60 * 1000;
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

export const stripConversationSnapshots = (
  conversation: SessionConversation
): SessionConversation => {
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

export const deriveToolExecutionId = (
  sessionId: string,
  payload: Partial<ToolStreamPayload>
): string => {
  // Standardized: use payload.id as the canonical tool execution ID
  if (typeof payload.id === 'string' && payload.id.trim()) {
    return payload.id.trim();
  }
  // Generate a unique ID if none provided (should not happen with properly formed payloads)
  return `${sessionId}:tool:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
};
