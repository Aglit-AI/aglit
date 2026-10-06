import { readAuthenticatedInitRemoteAuth } from './session-init-auth';

describe('authenticated initialization boundary', () => {
  it('uses the verified request principal rather than conflicting body/header claims', () => {
    const request = {
      remoteUser: { email: '  Owner@Example.Test  ' },
      headers: { 'x-aglit-user-email': 'attacker@example.test' },
      body: { remoteAuth: { authMode: 'api_key', userEmail: 'attacker@example.test' } },
    };
    expect(readAuthenticatedInitRemoteAuth(request)).toEqual({
      authMode: 'email',
      userEmail: 'owner@example.test',
    });
  });

  it.each([
    { body: { remoteAuth: { authMode: 'user', userEmail: 'owner@example.test' } } },
    { headers: { 'x-aglit-user-email': 'owner@example.test' } },
    { headers: { 'cf-access-authenticated-user-email': 'owner@example.test' } },
    { headers: { 'x-cloudflare-oauth-email': 'owner@example.test' } },
    {
      body: { requestedByEmail: 'owner@example.test', role: 'manager', workspaceId: 'workspace-1' },
    },
    { body: { delegation: { requestedByEmail: 'owner@example.test', signed: true } } },
    {},
    { remoteUser: { email: '  ' } },
  ])('leaves requests without an authenticated human metadata-free: %j', request => {
    expect(readAuthenticatedInitRemoteAuth(request as any)).toBeUndefined();
  });
});
