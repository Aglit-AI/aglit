import { buildMobilePublicAuthHeaders } from './mobilePublicAuthHeaders';

describe('buildMobilePublicAuthHeaders', () => {
  it('keeps a refreshed bearer token when stale session material is also present', () => {
    expect(
      buildMobilePublicAuthHeaders({
        accessToken: 'fresh-token',
        csrfToken: 'csrf-token',
        sessionId: 'stale-session',
      })
    ).toMatchObject({
      Authorization: 'Bearer fresh-token',
      'X-Aglit-Authorization': 'Bearer fresh-token',
      'x-aglit-public-chat-session': 'stale-session',
      'X-AGLIT-CSRF': 'csrf-token',
    });
  });

  it('supports cookie-only and bearer-only authentication material', () => {
    expect(buildMobilePublicAuthHeaders({ sessionId: 'session', csrfToken: 'csrf' })).toMatchObject(
      {
        'x-aglit-public-chat-session': 'session',
        'X-AGLIT-CSRF': 'csrf',
      }
    );
    expect(buildMobilePublicAuthHeaders({ accessToken: 'Bearer token' })).toEqual({
      Authorization: 'Bearer token',
      'X-Aglit-Authorization': 'Bearer token',
    });
  });
});
