import {
  claimProviderSessionLaunch,
  releaseProviderSessionLaunch,
  resetProviderSessionLaunchClaimsForTest,
} from './provider-session-launch-claim';

describe('provider session launch claim', () => {
  afterEach(resetProviderSessionLaunchClaimsForTest);

  it('allows only one synchronous claimant and requires the owner token to release', () => {
    const first = claimProviderSessionLaunch('session', 1_000);
    expect(first).not.toBeNull();
    expect(claimProviderSessionLaunch('session', 1_001)).toBeNull();
    expect(releaseProviderSessionLaunch('session', Symbol('wrong'))).toBe(false);
    expect(releaseProviderSessionLaunch('session', first!)).toBe(true);
    expect(claimProviderSessionLaunch('session', 1_002)).not.toBeNull();
  });

  it('recovers a stale abandoned claim without affecting unrelated sessions', () => {
    expect(claimProviderSessionLaunch('stale', 1_000)).not.toBeNull();
    expect(claimProviderSessionLaunch('other', 1_001)).not.toBeNull();
    expect(claimProviderSessionLaunch('stale', 121_001)).not.toBeNull();
    expect(claimProviderSessionLaunch('other', 1_002)).toBeNull();
  });
});
