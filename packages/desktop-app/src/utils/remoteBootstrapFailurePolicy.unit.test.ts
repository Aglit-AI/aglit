import {
  canRenderRemoteAuthenticatedScope,
  classifyRemoteBootstrapFailure,
  isAuthorizedRemoteScope,
  isRemoteDeviceUnavailableText,
  shouldRetainRemoteBootstrapAuth,
} from './remoteBootstrapFailurePolicy';

describe('employee switch shell authorization', () => {
  const mike = { deviceId: 'mike',  };

  it('retains a failure shell only for its previously authorized scope', () => {
    expect(isAuthorizedRemoteScope(mike, mike)).toBe(true);
    expect(isAuthorizedRemoteScope(mike, { deviceId: 'agle',  })).toBe(false);
    expect(isAuthorizedRemoteScope(mike, { deviceId: 'mike',  })).toBe(false);
    expect(isAuthorizedRemoteScope(null, mike)).toBe(false);
  });

  it('gates content throughout a switch even if the previous shell remains authorized', () => {
    const previousShell = {
      authorizedShell: true,
      runtimeReady: false,
      authenticated: false,
      optimisticContext: true,
      authorizedUnavailableScope: false,
    };
    expect(canRenderRemoteAuthenticatedScope({ ...previousShell, isSwitching: true })).toBe(false);
    expect(
      canRenderRemoteAuthenticatedScope({
        ...previousShell,
        isSwitching: false,
        optimisticContext: false,
        runtimeReady: true,
      })
    ).toBe(true);
  });
});

describe('bootstrap revalidation readiness', () => {
  const currentScope = { deviceId: 'mike-device',  };
  const ready = {
    authenticated: true,
    runtimeAuthReady: true,
    hasSessionCredentials: true,
    currentScope,
    authenticatedScope: currentScope,
  };

  it('keeps an authenticated employee usable during a same-scope page refresh', () => {
    expect(shouldRetainRemoteBootstrapAuth(ready)).toBe(true);
  });

  it.each([
    { currentScope: { deviceId: 'other-device',  } },
    { currentScope: { deviceId: 'mike-device',  } },
    { currentScope: { deviceId: 'mike-device',  } },
    { authenticatedScope: null },
    { authenticated: false },
    { runtimeAuthReady: false },
    { hasSessionCredentials: false },
  ])('does not retain readiness without a matching authenticated binding: %o', change => {
    expect(shouldRetainRemoteBootstrapAuth({ ...ready, ...change })).toBe(false);
  });
});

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

  it('treats Cloudflare origin pages as a retryable device failure', () => {
    expect(
      classifyRemoteBootstrapFailure(403, {
        error: 'verification_failed',
        message: 'error code: 1003\n',
      })
    ).toBe('device-unavailable');
  });

  it.each([
    'connect ECONNREFUSED 127.0.0.1:8787',
    'getaddrinfo ENOTFOUND missing-device.example',
    'TypeError: Failed to fetch',
  ])('treats %s as an unavailable device transport', message => {
    expect(isRemoteDeviceUnavailableText(message)).toBe(true);
    expect(classifyRemoteBootstrapFailure(500, { message })).toBe('device-unavailable');
  });
});
