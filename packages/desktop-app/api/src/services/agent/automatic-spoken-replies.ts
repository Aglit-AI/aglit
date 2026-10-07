const ENABLED_VALUES = new Set(['1', 'true', 'yes', 'on']);

export const AUTOMATIC_SPOKEN_REPLIES_ENV = 'AGLIT_AUTOMATIC_SPOKEN_REPLIES_ENABLED';

/**
 * Automatic spoken acknowledgements are temporarily disabled by default.
 *
 * Set AGLIT_AUTOMATIC_SPOKEN_REPLIES_ENABLED=true to restore the previous
 * voice-mode acknowledgement behavior without forking local and production
 * prompt construction.
 */
export function areAutomaticSpokenRepliesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ENABLED_VALUES.has(
    String(env[AUTOMATIC_SPOKEN_REPLIES_ENV] ?? '')
      .trim()
      .toLowerCase()
  );
}

export function buildAutomaticSpokenReplyInstruction(env: NodeJS.ProcessEnv = process.env): string {
  if (areAutomaticSpokenRepliesEnabled(env)) {
    return 'Immediately acknowledge with p1_system action=speak within 1 second of receiving a user message. This must be the first tool call before reasoning or other actions.';
  }

  return 'For a user follow-up received during active work, first acknowledge it with one short p1_system action=speak call, then follow the latest direction. Otherwise do not call speak merely for an automatic acknowledgement. Use speak for a distinct interim status, explanation, question, or blocker while work continues, putting the complete intended text in its text field. Deliver the complete final reply through p1_system respond_to_user so normal reply notifications remain intact. An active voice call already speaks the final reply: do not call speak and respond_to_user back to back for the same answer.';
}
