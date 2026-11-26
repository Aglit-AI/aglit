/** A held action that would enter a saved credential (a saved-password fill, or
 * an automatic answer to a macOS password prompt) is approved by a person in the
 * Aglit app. Every approval route an agent can reach calls this before it
 * approves, so an agent cannot start a fill in one chat and approve it from
 * another, through a task, or by posting "approve" into the chat.
 *
 * Fails closed: a record whose arguments are missing or not an object is
 * treated as a credential action. */
export function isSavedCredentialApproval(entry: { arguments?: unknown }): boolean {
  const value = entry.arguments;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
  const args = value as Record<string, unknown>;
  return args.action === 'fill_saved_password' || args.credential_id !== undefined ||
    (args.action === 'respond_system_prompt' && args.response === 'allow_once');
}

export const SAVED_CREDENTIAL_APPROVAL_REFUSAL =
  'Entering a saved password is approved by a person in the Aglit app, not by an agent.';
