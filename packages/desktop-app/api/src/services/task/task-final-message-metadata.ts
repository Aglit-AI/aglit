const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isCanonicalTaskFinalMessageMetadata(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  if (value['responseIntent'] !== undefined && value['responseIntent'] !== 'complete_task') {
    return false;
  }
  if (
    value['awaitFinalMessageTimedOut'] === true ||
    value['await_final_message_timed_out'] === true ||
    value['awaitFinalMessageBlockedByUnresolvedTodos'] === true ||
    value['await_final_message_blocked_by_unresolved_todos'] === true ||
    value['emailRelayFinalResponseMissing'] === true ||
    value['email_relay_final_response_missing'] === true
  ) {
    return false;
  }
  const finalMessage = value['finalMessage'] ?? value['final_message'];
  if (typeof finalMessage !== 'string' || finalMessage.trim().length === 0) {
    return false;
  }
  const completionMode =
    typeof value['completionMode'] === 'string'
      ? value['completionMode'].trim().toLowerCase()
      : typeof value['completion_mode'] === 'string'
        ? value['completion_mode'].trim().toLowerCase()
        : '';
  const finalMessageSource =
    typeof value['finalMessageSource'] === 'string'
      ? value['finalMessageSource'].trim().toLowerCase()
      : typeof value['final_message_source'] === 'string'
        ? value['final_message_source'].trim().toLowerCase()
        : '';
  return completionMode === 'respond_to_user' || finalMessageSource === 'respond_to_user';
}
