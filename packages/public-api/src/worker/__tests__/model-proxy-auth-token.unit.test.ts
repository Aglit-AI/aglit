import { describe, expect, it } from '@jest/globals';

import { resolveModelProxyAuthenticatedIdentity } from '../model-proxy-auth-token';

describe('resolveModelProxyAuthenticatedIdentity', () => {
  it('preserves a normalized user email when one is present', () => {
    expect(
      resolveModelProxyAuthenticatedIdentity({
        email: ' Allen@Aglit.AI ',
        deviceId: '6274c588cc041450',
      })
    ).toEqual({ email: 'allen@aglit.ai', deviceId: '6274c588cc041450' });
  });

  it('preserves a device-only identity for canonical allowlist lookup', () => {
    expect(resolveModelProxyAuthenticatedIdentity({ deviceId: '6274C588CC041450' })).toEqual({
      deviceId: '6274c588cc041450',
    });
  });

  it('rejects an empty identity', () => {
    expect(resolveModelProxyAuthenticatedIdentity({})).toBeNull();
  });
});
