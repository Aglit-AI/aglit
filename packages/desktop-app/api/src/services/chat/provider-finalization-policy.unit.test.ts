import {
  hasAuditedSessionHandoff,
  resolveProviderFinalizationRecoveryStrategy,
} from './provider-finalization-policy';

describe('provider finalization recovery policy', () => {
  it('selects native resume for an exited Codex provider with a valid thread', () => {
    expect(
      resolveProviderFinalizationRecoveryStrategy({
        provider: 'codex',
        nativeCodexSessionId: 'native-codex-thread',
      })
    ).toEqual({ kind: 'native_resume', nativeSessionId: 'native-codex-thread' });
  });

  it('never forks a fresh Codex continuation after native resume failure', () => {
    expect(
      resolveProviderFinalizationRecoveryStrategy({
        provider: 'codex',
        nativeCodexSessionId: 'missing-native-thread',
      })
    ).toEqual({ kind: 'native_resume', nativeSessionId: 'missing-native-thread' });
  });

  it('denies Codex recovery when its native thread is missing or invalid', () => {
    for (const nativeCodexSessionId of [null, '', '   ']) {
      expect(
        resolveProviderFinalizationRecoveryStrategy({
          provider: 'codex',
          nativeCodexSessionId,
        })
      ).toEqual({ kind: 'none' });
    }
  });

  it('keeps ordinary provider recovery on the fresh continuation path', () => {
    expect(
      resolveProviderFinalizationRecoveryStrategy({
        provider: 'gemini',
        nativeCodexSessionId: null,
      })
    ).toEqual({ kind: 'fresh_once' });
  });

  it('rejects provider prose as a session handoff after todos resolve', () => {
    expect(
      hasAuditedSessionHandoff({
        hasStructuredTerminalCompletion: false,
        clarificationRequested: false,
        hasUnresolvedTodos: false,
      })
    ).toBe(false);
  });

  it('accepts only completed audited replies or explicit clarification', () => {
    expect(
      hasAuditedSessionHandoff({
        hasStructuredTerminalCompletion: true,
        clarificationRequested: false,
        hasUnresolvedTodos: false,
      })
    ).toBe(true);
    expect(
      hasAuditedSessionHandoff({
        hasStructuredTerminalCompletion: false,
        clarificationRequested: true,
        hasUnresolvedTodos: true,
      })
    ).toBe(true);
    expect(
      hasAuditedSessionHandoff({
        hasStructuredTerminalCompletion: true,
        clarificationRequested: false,
        hasUnresolvedTodos: true,
      })
    ).toBe(false);
  });
});
