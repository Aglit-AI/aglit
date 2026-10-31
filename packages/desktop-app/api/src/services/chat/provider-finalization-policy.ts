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
