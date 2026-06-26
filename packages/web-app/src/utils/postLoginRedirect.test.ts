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

    expect(
      normalizePostLoginRedirect('https://aglit.aglit.ai/devices/device-1/chats?login=1')
    ).toBe('https://app.aglit.ai/devices/device-1/chats?login=1');

    expect(normalizePostLoginRedirect('https://aglit.ai/')).toBe('https://app.aglit.ai/');

    expect(
      normalizePostLoginRedirect(
        'http://anthropic.localhost:8788/remote-access?workspaceId=workspace123&deviceId=device123'
      )
    ).toBe(
      'http://anthropic.localhost:8788/remote-access?workspaceId=workspace123&deviceId=device123'
    );
  });

  it('rejects external redirect targets', () => {
    expect(normalizePostLoginRedirect('https://example.com/anything')).toBeNull();
    expect(normalizePostLoginRedirect('javascript:alert(1)')).toBeNull();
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

  it('detects OAuth callback query params', () => {
    expect(hasOAuthCallbackParams('?code=oauth-code&state=abc')).toBe(true);
    expect(hasOAuthCallbackParams('?redirectTo=https%3A%2F%2Fanthropic.aglit.ai')).toBe(false);
  });
});
