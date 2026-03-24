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
