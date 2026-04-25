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
