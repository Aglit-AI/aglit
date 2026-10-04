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

  return 'Do not call p1_system action=speak merely for an automatic acknowledgement. If you intentionally send a distinct interim user-facing status, explanation, question, or blocker while work continues, use p1_system action=speak and put the complete intended text in its text field because plain assistant prose may be truncated. Deliver the complete final reply through p1_system respond_to_user so normal reply notifications remain intact. An active voice call already speaks the final reply: do not call speak and respond_to_user back to back for the same answer.';
}
