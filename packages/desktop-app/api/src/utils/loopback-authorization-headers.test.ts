import { copyLoopbackAuthorizationHeaders } from './loopback-authorization-headers';

describe('copyLoopbackAuthorizationHeaders', () => {
  it('forwards verified authorization context to the consolidated loopback middleware', () => {
    expect(
      copyLoopbackAuthorizationHeaders({
        authorization: 'Bearer public-session',
        'x-aglit-authorization': 'signed-device-request',
        'x-aglit-user-token': 'user-token',
        'x-api-key': 'local-api-key',
        'x-aglit-user-email': 'user@example.com',
        'cf-access-authenticated-user-email': 'worker@example.com',
        'x-aglit-worker-email-version': 'v1',
        'x-aglit-worker-email-algorithm': 'ed25519',
        'x-aglit-worker-email-timestamp': '1234',
        'x-aglit-worker-email-nonce': 'nonce',
        'x-aglit-worker-email-signature': 'signature',
      })
    ).toEqual({
      Authorization: 'Bearer public-session',
      'x-aglit-authorization': 'signed-device-request',
      'x-aglit-user-token': 'user-token',
      'x-api-key': 'local-api-key',
      'x-aglit-user-email': 'user@example.com',
      'x-cloudflare-oauth-email': 'worker@example.com',
      'x-aglit-worker-email-version': 'v1',
      'x-aglit-worker-email-algorithm': 'ed25519',
      'x-aglit-worker-email-timestamp': '1234',
      'x-aglit-worker-email-nonce': 'nonce',
      'x-aglit-worker-email-signature': 'signature',
    });
  });

  it('drops unknown and non-string headers instead of widening loopback authority', () => {
    expect(
      copyLoopbackAuthorizationHeaders({
        authorization: ['Bearer first', 'Bearer second'],
        cookie: 'secret-cookie',
        'x-forwarded-for': '203.0.113.10',
        'x-cloudflare-oauth-email': 'verified@example.com',
      })
    ).toEqual({ 'x-cloudflare-oauth-email': 'verified@example.com' });
  });
});
