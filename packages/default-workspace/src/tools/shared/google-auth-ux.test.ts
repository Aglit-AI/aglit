/// <reference types="jest" />

import { jest } from '@jest/globals';

import { maybeResolveGoogleAuthUx } from './google-auth-ux';

describe('maybeResolveGoogleAuthUx', () => {
  const originalFetch = global.fetch;
  const originalOauthBaseUrl = process.env.AGLIT_OAUTH_BASE_URL;

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalOauthBaseUrl === undefined) {
      delete process.env.AGLIT_OAUTH_BASE_URL;
    } else {
      process.env.AGLIT_OAUTH_BASE_URL = originalOauthBaseUrl;
    }
    jest.restoreAllMocks();
  });

  it('opens the oauth page but does not complete auth automatically', async () => {
    process.env.AGLIT_OAUTH_BASE_URL = 'http://localhost:49217';

    const runTool = jest.fn(async ({ toolName, args }: any) => {
      expect(toolName).toBe('p1_browser');

      if (args.action === 'execute_javascript') {
        return {
          result: {
            pageUrl: 'https://docs.google.com/document/u/0/',
            pageTitle: 'Sign in - Google Accounts',
            loginHost: true,
            hasEmailInput: true,
            hasSignInControl: true,
            loginTextMatch: true,
            adminTextMatch: false,
            adminMatches: [],
          },
        };
      }

      if (args.action === 'navigate') {
        return {
          result: {
            tabId: 'oauth-tab-1',
            windowId: 'oauth-window-1',
          },
        };
      }

      throw new Error(`Unexpected browser action: ${String(args.action)}`);
    });

    global.fetch = jest.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe('http://localhost:49217/oauth/google/auth-url');
      return {
        ok: true,
        json: async () => ({
          authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?scope=openid%20email%20profile',
        }),
      } as Response;
    }) as typeof fetch;

    const resolution = await maybeResolveGoogleAuthUx({
      runtime: {
        runTool,
        unwrapToolResult: value => value,
      },
      target: { tabId: 'source-tab-1', appId: 'google_docs' },
      reasonPrefix: 'test google docs auth',
      appName: 'Google Docs',
      continueUrl: 'https://docs.google.com/document/u/0/',
      openOauthWhenLoginRequired: true,
    });

    expect(resolution?.reason).toBe('google_oauth_required');
    expect(resolution?.data.authUx).toMatchObject({
      oauthOpened: true,
      oauthTabId: 'oauth-tab-1',
      oauthWindowId: 'oauth-window-1',
      oauthUrl: 'https://accounts.google.com/o/oauth2/v2/auth?scope=openid%20email%20profile',
    });

    // The helper only inspects the current page and opens the OAuth page.
    // It does not wait for, or complete, the OAuth callback automatically.
    expect(runTool).toHaveBeenCalledTimes(2);
    expect(runTool.mock.calls.map(call => call[0]?.args?.action)).toEqual([
      'execute_javascript',
      'navigate',
    ]);
  });
});
