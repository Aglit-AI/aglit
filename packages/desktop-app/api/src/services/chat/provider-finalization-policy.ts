export type ProviderFinalizationRecoveryStrategy =
  | { kind: 'none' }
  | { kind: 'native_resume'; nativeSessionId: string }
  | { kind: 'fresh_once' };

export function resolveProviderFinalizationRecoveryStrategy(input: {
  provider: string;
  nativeCodexSessionId: string | null;
}): ProviderFinalizationRecoveryStrategy {
  if (input.provider !== 'codex') {
    return { kind: 'fresh_once' };
  }

  const nativeSessionId = input.nativeCodexSessionId?.trim();
  if (!nativeSessionId) {
    return { kind: 'none' };
  }
  return { kind: 'native_resume', nativeSessionId };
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
