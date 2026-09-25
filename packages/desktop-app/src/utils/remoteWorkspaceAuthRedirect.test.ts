import { describe, expect, it } from '@jest/globals';

import {
  buildRemoteWorkspaceLoginUrl,
  isRemoteWorkspaceLoginEntry,
  resolveRemoteWorkspaceLoginRedirect,
  shouldRedirectRemoteWorkspaceAuthToApp,
} from './remoteWorkspaceAuthRedirect';

describe('remoteWorkspaceAuthRedirect', () => {
  it('builds a production app login redirect for vanity hosts', () => {
    expect(
      buildRemoteWorkspaceLoginUrl(
        'https://anthropic.aglit.ai/remote-access?workspaceId=workspace123'
      )
    ).toBe('https://console.aglit.ai/?redirectTo=https%3A%2F%2Fanthropic.aglit.ai%2F&login=1');
  });

  it('builds a production app login redirect for browser-hosted scoped app routes', () => {
    expect(buildRemoteWorkspaceLoginUrl('https://console.aglit.ai/employees/device123/chats')).toBe(
      'https://console.aglit.ai/?redirectTo=https%3A%2F%2Fconsole.aglit.ai%2Fdevices%2Fdevice123%2Fworkspaces%2Fworkspace123%2Fchats&login=1'
    );
  });

  it('builds a local app login redirect for aglit.app vanity hosts', () => {
    expect(
      buildRemoteWorkspaceLoginUrl(
        'https://anthropic.aglit.app/remote-access?workspaceId=workspace123&deviceId=device123'
      )
    ).toBe(
      'https://console.aglit.app/?redirectTo=https%3A%2F%2Fanthropic.aglit.app%2Fdevices%2Fdevice123%2Fworkspaces%2Fworkspace123%2Fchats&login=1'
    );
  });

  it('builds a local app login redirect for localhost vanity hosts', () => {
    expect(
      buildRemoteWorkspaceLoginUrl(
        'http://anthropic.localhost:8788/remote-access?workspaceId=workspace123&deviceId=device123',
        {
          localAppOrigin: 'http://app.localhost:6173',
        }
      )
    ).toBe(
      'http://app.localhost:6173/?redirectTo=http%3A%2F%2Fanthropic.localhost%3A8788%2Fdevices%2Fdevice123%2Fworkspaces%2Fworkspace123%2Fchats&login=1'
    );
  });

  it('preserves the local app host and does not recursively wrap an existing login URL', () => {
    const scopedRoute = 'http://app.localhost:8788/employees/device123/chats/session123';
    const loginUrl = buildRemoteWorkspaceLoginUrl(scopedRoute);
    expect(loginUrl).toBe(
      'http://app.localhost:8788/?redirectTo=http%3A%2F%2Fapp.localhost%3A8788%2Fdevices%2Fdevice123%2Fworkspaces%2Fworkspace123%2Fchats%2Fsession123&login=1'
    );
    expect(buildRemoteWorkspaceLoginUrl(loginUrl)).toBe(loginUrl);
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

  it('normalizes legacy home redirects to the canonical chats route', () => {
    expect(
      buildRemoteWorkspaceLoginUrl(
        'http://anthropic.localhost:8788/remote-access?workspaceId=workspace123&deviceId=device123&surface=home',
        {
          localAppOrigin: 'http://app.localhost:6173',
        }
      )
    ).toBe(
      'http://app.localhost:6173/?redirectTo=http%3A%2F%2Fanthropic.localhost%3A8788%2Fdevices%2Fdevice123%2Fworkspaces%2Fworkspace123%2Fchats&login=1'
    );
  });
});
