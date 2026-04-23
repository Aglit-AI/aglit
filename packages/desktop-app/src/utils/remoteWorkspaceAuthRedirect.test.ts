import { describe, expect, it } from '@jest/globals';

import {
  buildRemoteWorkspaceLoginUrl,
  shouldRedirectRemoteWorkspaceAuthToApp,
} from './remoteWorkspaceAuthRedirect';

describe('remoteWorkspaceAuthRedirect', () => {
  it('builds a production app login redirect for vanity hosts', () => {
    expect(
      buildRemoteWorkspaceLoginUrl(
        'https://anthropic.aglit.ai/workspaces/aglref_workspace123?workspaceId=aglref_workspace123'
      )
    ).toBe(
      'https://app.aglit.ai/?redirectTo=https%3A%2F%2Fanthropic.aglit.ai%2Fworkspaces%2Faglref_workspace123%3FworkspaceId%3Daglref_workspace123&login=1'
    );
  });

  it('builds a local app login redirect for localhost vanity hosts', () => {
    expect(
      buildRemoteWorkspaceLoginUrl(
        'http://anthropic.localhost:8788/workspaces/aglref_workspace123?workspaceId=aglref_workspace123&deviceId=device123'
      )
    ).toBe(
      'http://localhost:6173/?redirectTo=http%3A%2F%2Fanthropic.localhost%3A8788%2Fworkspaces%2Faglref_workspace123%3FworkspaceId%3Daglref_workspace123%26deviceId%3Ddevice123&login=1'
    );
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
