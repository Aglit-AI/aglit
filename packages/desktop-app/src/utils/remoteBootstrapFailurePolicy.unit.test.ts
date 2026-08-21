import { classifyRemoteBootstrapFailure } from './remoteBootstrapFailurePolicy';

describe('classifyRemoteBootstrapFailure', () => {
  it('preserves the scoped route when an offline tunnel is reported with 401', () => {
    expect(classifyRemoteBootstrapFailure(401, { error: 'tunnel_unreachable' })).toBe(
      'device-unavailable'
    );
  });

  it.each([404, 408, 425, 429, 502, 503, 504, 524, 530])(
    'treats HTTP %s as a retryable device failure',
    status => {
      expect(classifyRemoteBootstrapFailure(status, null)).toBe('device-unavailable');
    }
  );

  it('keeps a real authentication failure distinct from transport recovery', () => {
    expect(classifyRemoteBootstrapFailure(401, { error: 'authentication_required' })).toBe(
      'authenticate'
    );
    expect(classifyRemoteBootstrapFailure(403, { error: 'device_forbidden' })).toBe('authenticate');
  });
});
