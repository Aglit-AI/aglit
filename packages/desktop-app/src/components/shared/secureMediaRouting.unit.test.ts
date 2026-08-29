import { shouldUseAuthenticatedSessionAssetFetch } from './secureMediaRouting';

describe('shouldUseAuthenticatedSessionAssetFetch', () => {
  it('keeps workspace proof frames off one-time browser URL signatures', () => {
    expect(
      shouldUseAuthenticatedSessionAssetFetch(
        '/remote-access/api/session-assets/sessions/session-1/browser/frame.png',
        true
      )
    ).toBe(true);
  });

  it('does not change public media or non-session resources', () => {
    expect(
      shouldUseAuthenticatedSessionAssetFetch('/session-assets/sessions/session-1/frame.png', false)
    ).toBe(false);
    expect(shouldUseAuthenticatedSessionAssetFetch('/remote-access/assets/logo.png', true)).toBe(
      false
    );
  });
});
