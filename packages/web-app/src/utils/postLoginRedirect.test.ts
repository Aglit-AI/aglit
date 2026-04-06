import { describe, expect, it } from '@jest/globals';

import {
  extractPostLoginRedirectFromSearch,
  hasOAuthCallbackParams,
  normalizePostLoginRedirect,
} from './postLoginRedirect';

describe('postLoginRedirect', () => {
  it('accepts vanity and localhost redirect targets', () => {
    expect(
      normalizePostLoginRedirect(
        'https://anthropic.aglit.ai/workspaces/aglref_workspace123?workspaceId=aglref_workspace123'
      )
    ).toBe(
      'https://anthropic.aglit.ai/workspaces/aglref_workspace123?workspaceId=aglref_workspace123'
    );

    expect(
      normalizePostLoginRedirect(
        'http://anthropic.localhost:8788/workspaces/aglref_workspace123?deviceId=device123'
      )
    ).toBe('http://anthropic.localhost:8788/workspaces/aglref_workspace123?deviceId=device123');
  });

  it('rejects external redirect targets', () => {
    expect(normalizePostLoginRedirect('https://example.com/anything')).toBeNull();
    expect(normalizePostLoginRedirect('javascript:alert(1)')).toBeNull();
  });

  it('extracts redirect targets and strips the query param', () => {
    expect(
      extractPostLoginRedirectFromSearch(
        '?redirectTo=https%3A%2F%2Fanthropic.aglit.ai%2Fworkspaces%2Fabc&foo=bar'
      )
    ).toEqual({
      redirectTo: 'https://anthropic.aglit.ai/workspaces/abc',
      nextSearch: '?foo=bar',
    });
  });

  it('detects OAuth callback query params', () => {
    expect(hasOAuthCallbackParams('?code=oauth-code&state=abc')).toBe(true);
    expect(hasOAuthCallbackParams('?redirectTo=https%3A%2F%2Fanthropic.aglit.ai')).toBe(false);
  });
});
