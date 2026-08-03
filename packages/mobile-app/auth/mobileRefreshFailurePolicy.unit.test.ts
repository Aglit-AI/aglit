import { classifyMobileRefreshFailure } from './mobileRefreshFailurePolicy';

describe('classifyMobileRefreshFailure', () => {
  it.each([400, 401, 403])('treats HTTP %s as invalid credentials', status => {
    expect(classifyMobileRefreshFailure(status)).toBe('invalid_credentials');
  });

  it.each([undefined, null, 0, 408, 429, 500, 502, 503, 504])(
    'preserves authentication for transient failure %s',
    status => {
      expect(classifyMobileRefreshFailure(status)).toBe('transient');
    }
  );
});
