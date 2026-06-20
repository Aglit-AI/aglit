export interface ProviderExitFinalizationDecisionInput {
  success: boolean;
  assistantResponse?: string | null;
  providerEventType?: string | null;
  alreadyFinalized: boolean;
  clarificationRequested: boolean;
  hasUnresolvedTodos: boolean;
}

export function shouldAutoFinalizeProviderExit(
  input: ProviderExitFinalizationDecisionInput
): boolean {
  if (!input.success) {
    return false;
  }

  const normalizedProviderEventType = input.providerEventType?.trim().toLowerCase() ?? null;
  if (
    normalizedProviderEventType &&
    normalizedProviderEventType !== 'final_answer' &&
    normalizedProviderEventType !== 'task_complete' &&
    normalizedProviderEventType !== 'respond_to_user_cancelled'
  ) {
    return false;
  }

  if (input.alreadyFinalized || input.clarificationRequested || input.hasUnresolvedTodos) {
    return false;
  }

  const assistantResponse = input.assistantResponse?.trim();
  return Boolean(assistantResponse);
}

export interface QueuedMessageCompletionDecisionInput {
  success: boolean;
  alreadyFinalized: boolean;
  clarificationRequested: boolean;
}

/**
 * A provider process exiting successfully only means the process ended cleanly.
 * A queued user message is handled only after user-visible finalization or a
 * deliberate awaiting-user state such as request_clarification/wait_for_message.
 */
export function shouldCompleteQueuedMessageOnProviderExit(
  input: QueuedMessageCompletionDecisionInput
): boolean {
  return input.success && (input.alreadyFinalized || input.clarificationRequested);
}

export interface ProviderExitAutoFinalizationEvent extends Record<string, unknown> {
  type: 'session_finalized';
  finalMessage: string;
  finalMessageSource: 'provider_final_answer';
  hiddenFromConversation: false;
  source: 'provider_exit_auto_finalize';
}

export function buildProviderExitAutoFinalizationEvent(
  assistantResponse?: string | null
): ProviderExitAutoFinalizationEvent | null {
  const finalMessage = assistantResponse?.trim();
  if (!finalMessage) {
    return null;
  }

  return {
    type: 'session_finalized',
    finalMessage,
    finalMessageSource: 'provider_final_answer',
    hiddenFromConversation: false,
    source: 'provider_exit_auto_finalize',
  };
}
