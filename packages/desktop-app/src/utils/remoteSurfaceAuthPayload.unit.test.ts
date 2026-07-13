import { shouldRetryRemoteAuthCheckWithoutSession } from './remoteSurfaceAuthPayload';

describe('shouldRetryRemoteAuthCheckWithoutSession', () => {
  it.each([
    [{ reason: 'invalid_session' }],
    [{ reason: 'missing_session' }],
    [{ message: 'Remote session is required to decrypt payload.' }],
    [{ message: 'authentication required' }],
  ])('returns true for recoverable remote session auth payloads: %j', payload => {
    expect(shouldRetryRemoteAuthCheckWithoutSession(payload)).toBe(true);
  });

  it('returns false for non-recoverable auth payloads', () => {
    expect(
      shouldRetryRemoteAuthCheckWithoutSession({
        reason: 'two_factor_required',
        message: 'Verification code required.',
      })
    ).toBe(false);
  });
});