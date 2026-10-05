import { shouldReleaseManualStopForFollowUp } from './chat-inactive-resume-policy';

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
