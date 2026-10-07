import type {
  AgentSecurityConfig,
  ProviderModelSettings,
  SessionConversation,
  ToolExecutionRecord,
  ToolId,
} from '@aglit-ai/types';
import { isValidToolId } from '@aglit-ai/types';
import type { ChatAgentSummary } from './types';
import type { ApiAgent } from '../../../types/api';
import type { Agent } from '../../../stores/agentStore';
import { resolveToolReason } from '../utils/toolReason';
import { isComposerDeliveryExecution } from '../timelineModel';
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

export type ToolStreamPayload = {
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
  if (isComposerDeliveryExecution(payload as ToolExecutionRecord)) {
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
    toolName === 'p1_system' &&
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

export const toAgentSummary = (
  input: Agent | ApiAgent | null | undefined
): ChatAgentSummary | null => {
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
    systemPrompt:
      typeof (input as { systemPrompt?: unknown }).systemPrompt === 'string'
        ? (input as { systemPrompt: string }).systemPrompt
        : undefined,
    memoryEnabled:
      typeof (input as { memoryEnabled?: unknown }).memoryEnabled === 'boolean'
        ? (input as { memoryEnabled: boolean }).memoryEnabled
        : undefined,
    riskInstructions:
      typeof (input as { riskInstructions?: unknown }).riskInstructions === 'string'
        ? (input as { riskInstructions: string }).riskInstructions
        : undefined,
    picture: resolvedPicture,
    examplePhrases: input.examplePhrases ?? [],
    introductionPhrases,
    fillerPhrases,
    version: typeof inputVersion === 'number' ? inputVersion : null,
    toolIds,
    tools: (input as { tools?: unknown[] }).tools,
    permissions: (input as { permissions?: unknown }).permissions,
    devices: (input as { devices?: unknown }).devices,
    equipment: (input as { equipment?: unknown }).equipment,
    deviceAccess: (input as { deviceAccess?: unknown }).deviceAccess,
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

const CLIENT_MESSAGE_ID_KEY = '__clientMessageId';
const CLIENT_MESSAGE_ID_PREFIX = 'client-msg:';
const LOCAL_OPTIMISTIC_ID_PREFIX = 'local-optimistic-';
const REMOTE_NEW_CHAT_ID_PREFIX = 'remote-new-chat-';
const LOCAL_OPTIMISTIC_SOURCE = 'local_optimistic_text_send';
const CLIENT_ECHO_SOURCE_VALUES = new Set([
  LOCAL_OPTIMISTIC_SOURCE,
  'queued_user_message',
  'remote_new_chat_handoff',
  'remote_scoped_launch',
  'hidden_queued_user_message',
]);
const CLIENT_ECHO_DEDUPE_WINDOW_MS = 5 * 60 * 1000;

type ConversationMessage = SessionConversation['messages'][number];

const getMessageStringField = (message: ConversationMessage, key: string): string | null => {
  const value = asRecord(message)?.[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
};

const getClientMessageId = (message: ConversationMessage): string | null =>
  getMessageStringField(message, 'clientMessageId') ??
  getMessageStringField(message, CLIENT_MESSAGE_ID_KEY);

const hasClientSideMessageEvidence = (message: ConversationMessage): boolean => {
  const clientMessageId = getClientMessageId(message);
  if (clientMessageId) {
    return true;
  }

  const messageId = getMessageStringField(message, 'id');
  if (
    messageId?.startsWith(CLIENT_MESSAGE_ID_PREFIX) ||
    messageId?.startsWith(LOCAL_OPTIMISTIC_ID_PREFIX) ||
    messageId?.startsWith(REMOTE_NEW_CHAT_ID_PREFIX)
  ) {
    return true;
  }

  const metadata = asRecord(asRecord(message)?.metadata);
  return typeof metadata?.source === 'string' && CLIENT_ECHO_SOURCE_VALUES.has(metadata.source);
};

const isClientEchoPlaceholder = (message: ConversationMessage): boolean => {
  if (message.role !== 'user') {
    return false;
  }
  if (asRecord(message)?.status === 'queued') {
    return true;
  }
  const metadata = asRecord(asRecord(message)?.metadata);
  if (typeof metadata?.source === 'string' && CLIENT_ECHO_SOURCE_VALUES.has(metadata.source)) {
    return true;
  }
  const messageId = getMessageStringField(message, 'id') ?? '';
  const clientMessageId = getClientMessageId(message) ?? '';
  return (
    messageId.startsWith(LOCAL_OPTIMISTIC_ID_PREFIX) ||
    messageId.startsWith(REMOTE_NEW_CHAT_ID_PREFIX) ||
    clientMessageId.startsWith(LOCAL_OPTIMISTIC_ID_PREFIX) ||
    clientMessageId.startsWith(REMOTE_NEW_CHAT_ID_PREFIX)
  );
};

const normalizeUserMessageContent = (message: ConversationMessage): string | null => {
  if (message.role !== 'user' || typeof message.content !== 'string') {
    return null;
  }
  return stripSystemPromptPrefix(message.content).trim();
};

const getMessageTime = (message: ConversationMessage): number | null => {
  const timestamp = asRecord(message)?.timestamp;
  const time =
    timestamp instanceof Date
      ? timestamp.getTime()
      : typeof timestamp === 'string' || typeof timestamp === 'number'
        ? new Date(timestamp).getTime()
        : NaN;
  return Number.isFinite(time) ? time : null;
};

const messageTimesAreClose = (
  previous: ConversationMessage,
  next: ConversationMessage
): boolean => {
  const previousTime = getMessageTime(previous);
  const nextTime = getMessageTime(next);
  if (previousTime === null || nextTime === null) {
    return false;
  }
  return Math.abs(nextTime - previousTime) <= CLIENT_ECHO_DEDUPE_WINDOW_MS;
};

const preserveClientMessageId = (
  message: ConversationMessage,
  clientMessageId: string | null
): ConversationMessage => {
  if (!clientMessageId || getClientMessageId(message)) {
    return message;
  }
  const messageWithClientId = {
    ...message,
    clientMessageId,
  } as ConversationMessage;
  (messageWithClientId as any)[CLIENT_MESSAGE_ID_KEY] = clientMessageId;
  return messageWithClientId;
};

const mergeDuplicateUserMessages = (
  previous: ConversationMessage,
  next: ConversationMessage
): ConversationMessage => {
  const previousClientId = getClientMessageId(previous);
  const nextClientId = getClientMessageId(next);
  const previousHasClientEvidence = hasClientSideMessageEvidence(previous);
  const nextHasClientEvidence = hasClientSideMessageEvidence(next);

  if (previousHasClientEvidence && !nextHasClientEvidence) {
    return preserveClientMessageId(next, previousClientId);
  }
  if (nextHasClientEvidence && !previousHasClientEvidence) {
    return preserveClientMessageId(previous, nextClientId);
  }
  return next;
};

const shouldDedupeUserMessageEcho = (
  previous: ConversationMessage,
  next: ConversationMessage
): boolean => {
  const previousContent = normalizeUserMessageContent(previous);
  const nextContent = normalizeUserMessageContent(next);
  if (!previousContent || previousContent !== nextContent) {
    return false;
  }

  const previousClientId = getClientMessageId(previous);
  const nextClientId = getClientMessageId(next);
  if (previousClientId && nextClientId && previousClientId === nextClientId) {
    return true;
  }
  const echo = isClientEchoPlaceholder(previous) || isClientEchoPlaceholder(next);
  if (previousClientId && nextClientId && previousClientId !== nextClientId && !echo) {
    return false;
  }

  if (!echo && !hasClientSideMessageEvidence(previous) && !hasClientSideMessageEvidence(next)) {
    return false;
  }

  return messageTimesAreClose(previous, next);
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

  const dedupedMessages: ConversationMessage[] = [];
  const clientMessageIndexes = new Map<string, number>();
  const latestUserMessageIndexesByContent = new Map<string, number>();
  sanitizedMessages.forEach(message => {
    const clientMessageId = getClientMessageId(message);
    const normalizedUserContent = normalizeUserMessageContent(message);
    if (clientMessageId) {
      const existingIndex = clientMessageIndexes.get(clientMessageId);
      if (existingIndex !== undefined) {
        const mergedMessage = mergeDuplicateUserMessages(dedupedMessages[existingIndex], message);
        dedupedMessages[existingIndex] = mergedMessage;
        const mergedContent = normalizeUserMessageContent(mergedMessage);
        if (mergedContent) {
          latestUserMessageIndexesByContent.set(mergedContent, existingIndex);
        }
        mutated = true;
        return;
      }
    }

    const matchingUserIndex = normalizedUserContent
      ? latestUserMessageIndexesByContent.get(normalizedUserContent)
      : undefined;
    const matchingUserMessage =
      matchingUserIndex !== undefined ? dedupedMessages[matchingUserIndex] : null;
    if (
      matchingUserIndex !== undefined &&
      normalizedUserContent &&
      matchingUserMessage &&
      shouldDedupeUserMessageEcho(matchingUserMessage, message)
    ) {
      const mergedMessage = mergeDuplicateUserMessages(matchingUserMessage, message);
      dedupedMessages[matchingUserIndex] = mergedMessage;
      const mergedClientId = getClientMessageId(mergedMessage);
      if (mergedClientId) {
        clientMessageIndexes.set(mergedClientId, matchingUserIndex);
      }
      latestUserMessageIndexesByContent.set(normalizedUserContent, matchingUserIndex);
      mutated = true;
      return;
    }

    dedupedMessages.push(message);
    const insertedIndex = dedupedMessages.length - 1;
    if (clientMessageId) {
      clientMessageIndexes.set(clientMessageId, insertedIndex);
    }
    if (normalizedUserContent) {
      latestUserMessageIndexesByContent.set(normalizedUserContent, insertedIndex);
    }
  });

  if (!mutated) {
    return conversation;
  }

  return {
    ...conversation,
    messages: dedupedMessages,
  };
};
