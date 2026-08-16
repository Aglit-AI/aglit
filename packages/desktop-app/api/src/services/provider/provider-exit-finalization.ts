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
