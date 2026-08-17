export type ProviderFinalizationRecoveryStrategy =
  | { kind: 'none' }
  | { kind: 'native_resume'; nativeSessionId: string }
  | { kind: 'fresh_once' };

export function resolveProviderFinalizationRecoveryStrategy(input: {
  provider: string;
  nativeCodexSessionId: string | null;
  nativeResumeFailed: boolean;
}): ProviderFinalizationRecoveryStrategy {
  if (input.provider !== 'codex') {
    return { kind: 'fresh_once' };
  }

  const nativeSessionId = input.nativeCodexSessionId?.trim();
  if (!nativeSessionId) {
    return { kind: 'none' };
  }
  if (input.nativeResumeFailed) {
    return { kind: 'fresh_once' };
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
