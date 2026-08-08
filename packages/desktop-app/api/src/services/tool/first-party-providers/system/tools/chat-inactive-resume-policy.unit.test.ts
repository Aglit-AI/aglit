import {
  resolveInactiveChatCodexResumeSessionId,
  shouldResumeInactiveChatSession,
} from './chat-inactive-resume-policy';

describe('shouldResumeInactiveChatSession', () => {
  it('resumes a resolved inactive session without the hidden resume flag', () => {
    expect(
      shouldResumeInactiveChatSession({
        explicitInactiveResume: false,
        resolvedSessionExists: true,
        hasRunningInvocation: false,
        manuallyStopped: false,
      })
    ).toBe(true);
  });

  it('does not relaunch a running or manually stopped session', () => {
    const baseState = {
      explicitInactiveResume: false,
      resolvedSessionExists: true,
    };

    expect(
      shouldResumeInactiveChatSession({
        ...baseState,
        hasRunningInvocation: true,
        manuallyStopped: false,
      })
    ).toBe(false);
    expect(
      shouldResumeInactiveChatSession({
        ...baseState,
        hasRunningInvocation: false,
        manuallyStopped: true,
      })
    ).toBe(false);
  });

  it('preserves explicit resume support when no session was resolved', () => {
    expect(
      shouldResumeInactiveChatSession({
        explicitInactiveResume: true,
        resolvedSessionExists: false,
        hasRunningInvocation: false,
        manuallyStopped: false,
      })
    ).toBe(true);
  });

  it('restarts inactive Codex sessions from the persisted Aglit timeline', () => {
    expect(resolveInactiveChatCodexResumeSessionId()).toBeNull();
  });
});
