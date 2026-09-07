import { shouldResumeInactiveChatSession } from './chat-inactive-resume-policy';

describe('shouldResumeInactiveChatSession', () => {
  it('resumes a resolved inactive session without the hidden resume flag', () => {
    expect(
      shouldResumeInactiveChatSession({
        explicitInactiveResume: undefined,
        resolvedSessionExists: true,
        hasRunningInvocation: false,
        manuallyStopped: false,
      })
    ).toBe(true);
  });

  it('honors queue-only requests for a resolved inactive session', () => {
    expect(
      shouldResumeInactiveChatSession({
        explicitInactiveResume: false,
        resolvedSessionExists: true,
        hasRunningInvocation: false,
        manuallyStopped: false,
      })
    ).toBe(false);
  });

  it('does not relaunch a running or manually stopped session', () => {
    const baseState = {
      explicitInactiveResume: undefined,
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
});
