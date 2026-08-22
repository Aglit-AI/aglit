import { describe, expect, it } from '@jest/globals';

import {
  extractPostLoginRedirectFromSearch,
  hasOAuthCallbackParams,
  normalizePostLoginRedirect,
} from './postLoginRedirect';

describe('postLoginRedirect', () => {
  it('canonicalizes production redirects to app.aglit.ai and keeps localhost targets local', () => {
    expect(
      normalizePostLoginRedirect(
        'https://anthropic.aglit.ai/remote-access?workspaceId=workspace123'
      )
    ).toBe('https://app.aglit.ai/remote-access?workspaceId=workspace123');

    expect(normalizePostLoginRedirect('https://app.aglit.ai/devices/device-1/chats?login=1')).toBe(
      'https://app.aglit.ai/devices/device-1/chats?login=1'
    );

    expect(normalizePostLoginRedirect('https://aglit.ai/')).toBe('https://app.aglit.ai/');

    expect(
      normalizePostLoginRedirect(
        'http://anthropic.localhost:8788/remote-access?workspaceId=workspace123&deviceId=device123'
      )
    ).toBe(
      'http://anthropic.localhost:8788/remote-access?workspaceId=workspace123&deviceId=device123'
    );

    expect(
      normalizePostLoginRedirect(
        'https://anthropic.aglit.dev/remote-access?workspaceId=workspace123&deviceId=device123'
      )
    ).toBe(
      'https://anthropic.aglit.dev/remote-access?workspaceId=workspace123&deviceId=device123'
    );
  });

  it('rejects external redirect targets', () => {
    expect(normalizePostLoginRedirect('https://example.com/anything')).toBeNull();
    expect(normalizePostLoginRedirect('javascript:alert(1)')).toBeNull();
  });

  it('allows only the explicitly configured secure local-development hostname', () => {
    const configuredRoute =
      'https://local-phone-test.trycloudflare.com/devices/device-1/chats/session-1';

    expect(normalizePostLoginRedirect(configuredRoute)).toBeNull();
    expect(
      normalizePostLoginRedirect(configuredRoute, ['local-phone-test.trycloudflare.com'])
    ).toBe(configuredRoute);
    expect(
      normalizePostLoginRedirect(
        'https://another-phone-test.trycloudflare.com/devices/device-1/chats/session-1',
        ['local-phone-test.trycloudflare.com']
      )
    ).toBeNull();
  });

  it('extracts redirect targets and strips the query param', () => {
    expect(
      extractPostLoginRedirectFromSearch(
        '?redirectTo=https%3A%2F%2Fanthropic.aglit.ai%2Fremote-access%3FworkspaceId%3Dabc&foo=bar'
      )
    ).toEqual({
      redirectTo: 'https://app.aglit.ai/remote-access?workspaceId=abc',
      nextSearch: '?foo=bar',
    });
  });

  it('unwraps recursively nested local login redirects to the original scoped route', () => {
    const scopedRoute =
      'http://app.localhost:8788/devices/device123/workspaces/workspace123/chats/session123';
    const firstLogin = `http://app.localhost:8788/?redirectTo=${encodeURIComponent(scopedRoute)}&login=1`;
    const nestedLogin = `http://localhost:8788/?redirectTo=${encodeURIComponent(firstLogin)}&login=1`;

    expect(normalizePostLoginRedirect(nestedLogin)).toBe(scopedRoute);
  });

  it('rejects cyclic login redirects', () => {
    expect(
      normalizePostLoginRedirect(
        'http://localhost:8788/?redirectTo=http%3A%2F%2Flocalhost%3A8788%2F%3Flogin%3D1&login=1'
      )
    ).toBeNull();
  });

  it('detects OAuth callback query params', () => {
    expect(hasOAuthCallbackParams('?code=oauth-code&state=abc')).toBe(true);
    expect(hasOAuthCallbackParams('?redirectTo=https%3A%2F%2Fanthropic.aglit.ai')).toBe(false);
  });
});
