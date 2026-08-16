export function canRecoverProviderExitForFinalization(
  provider: string,
  nativeCodexSessionId: string | null
): boolean {
  return provider !== 'codex' || nativeCodexSessionId !== null;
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
