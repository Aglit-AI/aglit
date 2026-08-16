import {
  canRecoverProviderExitForFinalization,
  hasAuditedSessionHandoff,
} from './provider-finalization-policy';

describe('provider finalization recovery policy', () => {
  it('resumes an exited Codex provider only through its native thread', () => {
    expect(canRecoverProviderExitForFinalization('codex', 'native-codex-thread')).toBe(true);
    expect(canRecoverProviderExitForFinalization('codex', null)).toBe(false);
  });

  it('keeps ordinary provider recovery enabled', () => {
    expect(canRecoverProviderExitForFinalization('gemini', null)).toBe(true);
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
