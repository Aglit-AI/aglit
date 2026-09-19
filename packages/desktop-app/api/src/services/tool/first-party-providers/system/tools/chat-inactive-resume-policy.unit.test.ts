import {
  shouldReleaseManualStopForFollowUp,
  shouldResumeInactiveChatSession,
} from './chat-inactive-resume-policy';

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

describe('shouldReleaseManualStopForFollowUp', () => {
  it('releases a manual stop only for an explicit user continuation', () => {
    expect(
      shouldReleaseManualStopForFollowUp({
        manuallyStopped: true,
        userInitiated: true,
        explicitInactiveResume: true,
      })
    ).toBe(true);

    for (const input of [
      { manuallyStopped: false, userInitiated: true, explicitInactiveResume: true },
      { manuallyStopped: true, userInitiated: false, explicitInactiveResume: true },
      { manuallyStopped: true, userInitiated: true, explicitInactiveResume: false },
      { manuallyStopped: true, userInitiated: true, explicitInactiveResume: undefined },
    ]) {
      expect(shouldReleaseManualStopForFollowUp(input)).toBe(false);
    }
  });
});
