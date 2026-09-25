const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { applyInitialSharedEndpointOverrides } = require('./initial-remote-surface-override');

describe('applyInitialSharedEndpointOverrides', () => {
  it('propagates an explicit shared override after production defaults are applied', () => {
    const environment = {
      EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL: 'https://console.aglit.ai/',
      EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS: 'https://console.aglit.ai/',
    };
    const initialEnvironment = {
      EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL: 'https://console.aglit.app/',
    };

    assert.deepEqual(applyInitialSharedEndpointOverrides(environment, initialEnvironment), {
      EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL: 'https://console.aglit.app/',
    });
    assert.equal(environment.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS, 'https://console.aglit.app/');
    assert.equal(
      environment.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_ANDROID,
      'https://console.aglit.app/'
    );
  });

  it('preserves an explicit platform override over the shared value', () => {
    const environment = {};
    const initialEnvironment = {
      EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL: 'https://shared.invalid/',
      EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS: 'https://ios.invalid/',
    };

    applyInitialSharedEndpointOverrides(environment, initialEnvironment);

    assert.equal(environment.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_IOS, 'https://ios.invalid/');
    assert.equal(
      environment.EXPO_PUBLIC_REMOTE_SURFACE_HOST_URL_ANDROID,
      'https://shared.invalid/'
    );
  });

  it('propagates API and remote-access endpoints to iOS-specific keys', () => {
    const environment = {};
    const initialEnvironment = {
      EXPO_PUBLIC_API_BASE_URL: 'http://mobile-host.local:18088/api',
      EXPO_PUBLIC_REMOTE_ACCESS_API_URL: 'http://mobile-host.local:18088/remote-access/api',
    };

    applyInitialSharedEndpointOverrides(environment, initialEnvironment);

    assert.equal(environment.EXPO_PUBLIC_API_BASE_URL_IOS, 'http://mobile-host.local:18088/api');
    assert.equal(
      environment.EXPO_PUBLIC_REMOTE_ACCESS_API_URL_IOS,
      'http://mobile-host.local:18088/remote-access/api'
    );
  });
});
