import { shouldRetrySecureMediaStatus } from './secureMediaRetryPolicy';

describe('secure media retry policy', () => {
  it('does not retry permanent missing or invalid asset responses', () => {
    expect(shouldRetrySecureMediaStatus(400)).toBe(false);
    expect(shouldRetrySecureMediaStatus(404)).toBe(false);
  });

  it('retries transient upstream failures', () => {
    expect(shouldRetrySecureMediaStatus(408)).toBe(true);
    expect(shouldRetrySecureMediaStatus(429)).toBe(true);
    expect(shouldRetrySecureMediaStatus(502)).toBe(true);
  });
});
