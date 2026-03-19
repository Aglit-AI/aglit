/// <reference types="jest" />

import { runToolAction } from './actions/generated/impl';

jest.mock('../../../web-sdk', () => ({
  runTool: jest.fn(async () => ({})),
  sleep: jest.fn(async () => undefined),
  unwrapToolResult: jest.fn((value: unknown) => value),
}));

describe('custom_web_microsoft_365', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.MICROSOFT_GRAPH_ACCESS_TOKEN;
    jest.clearAllMocks();
  });

  it('returns oauth popup guidance when no token is available', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('offline');
    }) as any;

    const result = await runToolAction({
      toolId: 'custom_web_microsoft_365',
      action: 'open',
      input: {},
    });

    expect(result.needsUserAction).toBe(true);
    expect(result.reason).toBe('oauth_required');
    expect(result.ready).toBe(false);
    expect(String(result.nextStepHint || '')).toContain('OAuth popup');
    expect(String(result.browserFallbackHint || '')).toContain('p1_browser');
  });

  it('returns admin action guidance when Graph reports tenant consent is required', async () => {
    process.env.MICROSOFT_GRAPH_ACCESS_TOKEN = 'token';
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: async () =>
          JSON.stringify({
            error: {
              code: 'Authorization_RequestDenied',
              message:
                'Not authorized by your organization. Contact your admin for tenant consent.',
            },
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          authUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
        }),
      }) as any;

    const result = await runToolAction({
      toolId: 'custom_web_microsoft_365',
      action: 'open',
      input: {},
    });

    expect(result.needsUserAction).toBe(true);
    expect(result.reason).toBe('admin_action_required');
    expect(String(result.nextStepHint || '')).toContain('Microsoft Entra admin');
    expect(String(result.browserFallbackHint || '')).toContain('p1_browser');
  });

  it('uses Graph search semantics when authenticated', async () => {
    process.env.MICROSOFT_GRAPH_ACCESS_TOKEN = 'token';
    global.fetch = jest.fn(async (input: unknown) => {
      const url = String(input);
      if (url.includes('/search/query')) {
        return {
          ok: true,
          text: async () =>
            JSON.stringify({
              value: [
                {
                  hitsContainers: [
                    {
                      total: 1,
                    },
                  ],
                },
              ],
            }),
        };
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as any;

    const result = await runToolAction({
      toolId: 'custom_web_microsoft_365',
      action: 'search',
      input: { query: 'quarterly plan' },
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      source: 'graph',
      query: 'quarterly plan',
      entityTypes: ['message', 'driveItem', 'event'],
    });
  });
});
