import { describe, expect, it } from '@jest/globals';

import {
  buildRemoteOAuthRecoveryLoginUrl,
  isRemoteWorkspaceLoginEntry,
  resolveRemoteWorkspaceLoginRedirect,
  shouldRedirectRemoteWorkspaceAuthToApp,
} from './remoteWorkspaceAuthRedirect';

describe('remoteWorkspaceAuthRedirect', () => {
  it('starts normal sign-in without copying the failed callback or its query into the return route', () => {
    const recoveryUrl = new URL(
      buildRemoteOAuthRecoveryLoginUrl(
        'https://console.aglit.ai/oauth/callback?code=synthetic-code&state=synthetic-state#error'
      )
    );
    expect(recoveryUrl.origin).toBe('https://aglit.ai');
    expect(recoveryUrl.pathname).toBe('/');
    expect(recoveryUrl.searchParams.get('login')).toBe('1');
    expect(recoveryUrl.searchParams.get('redirectTo')).toBe('https://console.aglit.ai/');
    expect([...recoveryUrl.searchParams.keys()].sort()).toEqual(['login', 'redirectTo']);
    expect(recoveryUrl.hash).toBe('');
    expect(recoveryUrl.toString()).not.toContain('synthetic-');
    expect(recoveryUrl.toString()).not.toContain('callback');
  });

  it('recognizes a hosted login entry and restores its scoped route after authentication', () => {
    const loginUrl =
      'https://console.aglit.ai/?login=1&redirectTo=%2Fdevices%2Fdevice123%2Fworkspaces%2Fworkspace123%2Fchats%3Fqa%3D1';

    expect(isRemoteWorkspaceLoginEntry(loginUrl)).toBe(true);
    expect(resolveRemoteWorkspaceLoginRedirect(loginUrl)).toBe(
      'https://console.aglit.ai/devices/device123/workspaces/workspace123/chats?qa=1'
    );
  });

  it('rejects untrusted hosted-login redirect targets', () => {
    const loginUrl =
      'https://console.aglit.ai/?login=1&redirectTo=https%3A%2F%2Fexample.com%2Fsteal';

    expect(isRemoteWorkspaceLoginEntry(loginUrl)).toBe(true);
    expect(resolveRemoteWorkspaceLoginRedirect(loginUrl)).toBeNull();
  });

  it('redirects only on auth_required workspace responses', () => {
    expect(
      shouldRedirectRemoteWorkspaceAuthToApp({
        status: 401,
        payload: { code: 'auth_required' },
        isPublicChatMode: true,
        routeScope: 'workspace',
      })
    ).toBe(true);

    expect(
      shouldRedirectRemoteWorkspaceAuthToApp({
        status: 401,
        payload: { code: 'auth_required', requiresEmail: true },
        isPublicChatMode: true,
        routeScope: 'workspace',
      })
    ).toBe(false);

    expect(
      shouldRedirectRemoteWorkspaceAuthToApp({
        status: 401,
        payload: {
          error: 'Unauthorized',
          message:
            'Missing authentication. Provide session cookie or Authorization: Bearer <google_access_token> header.',
        },
        isPublicChatMode: true,
        routeScope: 'workspace',
      })
    ).toBe(true);

    expect(
      shouldRedirectRemoteWorkspaceAuthToApp({
        status: 401,
        payload: { code: 'auth_required' },
        isPublicChatMode: false,
        routeScope: 'workspace',
      })
    ).toBe(true);

    expect(
      shouldRedirectRemoteWorkspaceAuthToApp({
        status: 502,
        payload: { code: 'tunnel_unreachable' },
        isPublicChatMode: true,
        routeScope: 'workspace',
      })
    ).toBe(false);
  });
});
