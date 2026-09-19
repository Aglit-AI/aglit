export type ProviderFinalizationRecoveryStrategy =
  | { kind: 'none' }
  | { kind: 'native_resume'; nativeSessionId: string }
  | { kind: 'fresh_once' };

export type InvalidCodexNativeResumeReason =
  | 'native_resume_missing_custom_tool_output'
  | 'native_resume_rollout_missing';

/**
 * Classify only authoritative native-thread corruption/missing-state errors. Generic provider
 * failures must keep the original thread so retries cannot silently fork a valid conversation.
 */
export function classifyInvalidCodexNativeResume(
  text: string
): InvalidCodexNativeResumeReason | null {
  if (text.includes('Custom tool call output is missing for call id:')) {
    return 'native_resume_missing_custom_tool_output';
  }
  if (/thread\/resume(?:\s+failed)?:.*\bno rollout found for thread id\b/i.test(text)) {
    return 'native_resume_rollout_missing';
  }
  return null;
}

export function resolveProviderFinalizationRecoveryStrategy(input: {
  provider: string;
  nativeCodexSessionId?: string | null;
  nativeSessionId?: string | null;
}): ProviderFinalizationRecoveryStrategy {
  const nativeSessionId = (input.nativeSessionId ?? input.nativeCodexSessionId)?.trim() ?? '';
  if (input.provider === 'codex' || input.provider === 'grok') {
    if (!nativeSessionId) {
      return { kind: 'none' };
    }
    return { kind: 'native_resume', nativeSessionId };
  }

  return { kind: 'fresh_once' };
}

export function hasAuditedSessionHandoff(input: {
  hasStructuredTerminalCompletion: boolean;
  clarificationRequested: boolean;
  hasUnresolvedTodos: boolean;
}): boolean {
  return (
    input.clarificationRequested ||
    (input.hasStructuredTerminalCompletion && !input.hasUnresolvedTodos)
  );
}

export function shouldPromoteCompletedProviderMessage(input: {
  providerTurnCompleted: boolean;
  finalMessage: string | null | undefined;
  hasUnresolvedTodos: boolean;
  hasCompletedTerminalHandoff: boolean;
  hasPendingApproval: boolean;
  hasPendingInputRequest: boolean;
}): boolean {
  return (
    input.providerTurnCompleted &&
    typeof input.finalMessage === 'string' &&
    input.finalMessage.trim().length > 0 &&
    !input.hasUnresolvedTodos &&
    !input.hasCompletedTerminalHandoff &&
    !input.hasPendingApproval &&
    !input.hasPendingInputRequest
  );
}

/**
 * A provider's clean final text is still useful to the user when unfinished todos prevent a
 * terminal handoff. Publish it as a non-terminal progress reply, while leaving task completion
 * and recovery state untouched. This is intentionally narrower than terminal promotion.
 */
export function shouldPublishCompletedProviderProgress(input: {
  providerTurnCompleted: boolean;
  finalMessage: string | null | undefined;
  hasUnresolvedTodos: boolean;
  hasCompletedTerminalHandoff: boolean;
  hasPendingApproval: boolean;
  hasPendingInputRequest: boolean;
}): boolean {
  return (
    input.providerTurnCompleted &&
    typeof input.finalMessage === 'string' &&
    input.finalMessage.trim().length > 0 &&
    input.hasUnresolvedTodos &&
    !input.hasCompletedTerminalHandoff &&
    !input.hasPendingApproval &&
    !input.hasPendingInputRequest
  );
}

type DurableReplyTimelineEntry = {
  role?: string;
  tool_name?: string;
  toolName?: string;
  content?: string;
  is_error?: boolean;
  isError?: boolean;
  arguments?: Record<string, unknown>;
  hidden?: boolean;
  hidden_from_conversation?: boolean;
  hiddenFromConversation?: boolean;
  metadata?: Record<string, unknown>;
};

export function isVisibleAssistantReplyEntry(entry: DurableReplyTimelineEntry): boolean {
  const metadata = entry.metadata ?? {};
  const messageType =
    typeof metadata.messageType === 'string' ? metadata.messageType.trim().toLowerCase() : '';
  return (
    entry.role === 'assistant' &&
    typeof entry.content === 'string' &&
    entry.content.trim().length > 0 &&
    entry.hidden !== true &&
    entry.hidden_from_conversation !== true &&
    entry.hiddenFromConversation !== true &&
    metadata.hiddenFromConversation !== true &&
    metadata.hidden_from_conversation !== true &&
    messageType !== 'thought' &&
    metadata.isReasoning !== true
  );
}

const SUCCESSFUL_SYSTEM_TOOL_RESULT = /^(ok|success)$/i;

export function isSuccessfulTerminalSystemToolResult(input: {
  content?: unknown;
  isError?: boolean;
  is_error?: boolean;
  metadata?: Record<string, unknown> | null;
}): boolean {
  if (input.isError === true || input.is_error === true) {
    return false;
  }
  if (input.metadata?.isExecuting === true) {
    return false;
  }
  const text = typeof input.content === 'string' ? input.content.trim() : '';
  if (!text || text === 'PENDING_EXECUTION') {
    return false;
  }
  // A waiting interaction can resolve by returning the next user message instead of a
  // conventional JSON success payload. The tool boundary persists this explicit marker
  // only after the wait has completed, so it is the durable success signal for that path.
  if (input.metadata?.waitingForUserResolved === true) {
    return true;
  }
  if (SUCCESSFUL_SYSTEM_TOOL_RESULT.test(text)) {
    return true;
  }
  // Canonical non-waiting respond_to_user success from SystemToolsProvider.
  // This is a tool receipt, not arbitrary provider prose; errors and pending
  // execution were rejected above, and callers enforce the terminal tool action.
  if (text === 'Response delivered to the user.') {
    return true;
  }
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
      }
      if (parsed.success === false || parsed.isError === true || parsed.error) {
        return false;
      }
      return (
        parsed.success === true ||
        parsed.action === 'respond_to_user' ||
        parsed.action === 'request_clarification'
      );
    } catch {
      return false;
    }
  }
  return false;
}

export function isSuccessfulRespondToUserToolEntry(entry: DurableReplyTimelineEntry): boolean {
  const toolName = entry.tool_name || entry.toolName;
  if (entry.role !== 'tool' || toolName !== 'p1_system') {
    return false;
  }
  const action = typeof entry.arguments?.action === 'string' ? entry.arguments.action.trim() : '';
  if (action !== 'respond_to_user') {
    return false;
  }
  return isSuccessfulTerminalSystemToolResult(entry);
}

export function hasDurableVisibleAssistantReplyAfterLatestUserMessage(
  entries: DurableReplyTimelineEntry[]
): boolean {
  let latestUserIndex = -1;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry.role === 'user' && typeof entry.content === 'string' && entry.content.trim()) {
      latestUserIndex = index;
    }
  }
  if (latestUserIndex < 0) return false;

  return entries.slice(latestUserIndex + 1).some(entry => {
    if (isSuccessfulRespondToUserToolEntry(entry)) {
      return true;
    }
    const metadata = entry.metadata ?? {};
    return (
      isVisibleAssistantReplyEntry(entry) &&
      (metadata.messageType === 'message' || metadata.providerExitAutoFinalized === true)
    );
  });
}
