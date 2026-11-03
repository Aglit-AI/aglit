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
  return (areAutomaticSpokenRepliesEnabled(env)
    ? 'Acknowledge new user messages promptly with native assistant commentary. '
    : 'Acknowledge a user follow-up during active work with brief native assistant commentary. ') +
    'Use native commentary for distinct progress and a native final answer for the complete reply. The original Codex voice harness speaks these messages during an active call. Do not duplicate them with a speech tool.';
}
