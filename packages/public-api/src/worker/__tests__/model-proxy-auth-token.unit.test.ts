import { describe, expect, it } from '@jest/globals';

import { resolveModelProxyAuthenticatedEmail } from '../model-proxy-auth-token';

describe('resolveModelProxyAuthenticatedEmail', () => {
  it('preserves a normalized user email when one is present', () => {
    expect(
      resolveModelProxyAuthenticatedEmail({
        email: ' Allen@Aglit.AI ',
        deviceId: '6274c588cc041450',
      })
    ).toBe('allen@aglit.ai');
  });

  it('maps a device-only identity to the ModelsWorker device allowlist address', () => {
    expect(resolveModelProxyAuthenticatedEmail({ deviceId: '6274C588CC041450' })).toBe(
      'device-6274c588cc041450@devices.aglit.ai'
    );
  });

  it('rejects an empty identity', () => {
    expect(resolveModelProxyAuthenticatedEmail({})).toBeNull();
  });
});
