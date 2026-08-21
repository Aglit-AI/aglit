export type ProviderFinalizationRecoveryStrategy =
  | { kind: 'none' }
  | { kind: 'native_resume'; nativeSessionId: string }
  | { kind: 'fresh_once' };

export function resolveProviderFinalizationRecoveryStrategy(input: {
  provider: string;
  nativeCodexSessionId: string | null;
}): ProviderFinalizationRecoveryStrategy {
  if (input.provider !== 'codex') {
    return { kind: 'fresh_once' };
  }

  const nativeSessionId = input.nativeCodexSessionId?.trim();
  if (!nativeSessionId) {
    return { kind: 'none' };
  }
  return { kind: 'native_resume', nativeSessionId };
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

type DurableReplyTimelineEntry = {
  role?: string;
  content?: string;
  hidden?: boolean;
  hidden_from_conversation?: boolean;
  hiddenFromConversation?: boolean;
  metadata?: Record<string, unknown>;
};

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
    const metadata = entry.metadata ?? {};
    return (
      entry.role === 'assistant' &&
      typeof entry.content === 'string' &&
      entry.content.trim().length > 0 &&
      entry.hidden !== true &&
      entry.hidden_from_conversation !== true &&
      entry.hiddenFromConversation !== true &&
      metadata.hiddenFromConversation !== true &&
      metadata.hidden_from_conversation !== true &&
      (metadata.messageType === 'message' || metadata.providerExitAutoFinalized === true)
    );
  });
}
