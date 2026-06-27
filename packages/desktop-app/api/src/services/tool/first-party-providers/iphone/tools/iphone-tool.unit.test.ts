import { IphoneTool } from './iphone-tool';

const textResponse = (payload: unknown, init?: { status?: number }): Response =>
  ({
    ok: (init?.status ?? 200) >= 200 && (init?.status ?? 200) < 300,
    status: init?.status ?? 200,
    text: async () => JSON.stringify(payload),
  }) as Response;

const resultText = (result: Awaited<ReturnType<IphoneTool['execute']>>): string =>
  Array.isArray(result.content) && result.content[0]?.type === 'text'
    ? String(result.content[0].text ?? '')
    : '';

describe('IphoneTool device access', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('fails device actions when the host bridge has no connected iPhone', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({ ok: true, devices: [] });
      }
      return textResponse({ ok: true });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'launch',
      bundleId: 'ai.aglit.mobile',
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('No connected iPhone');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('rejects caller-supplied UDIDs that are not currently listed by the bridge', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      return textResponse({ ok: true });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'unlock',
      udid: 'unlisted-udid',
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('unlisted-udid');
    expect(resultText(result)).toContain('not connected');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('allows actions against a connected iPhone returned by the bridge', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/launch')) {
        return textResponse({ ok: true, launched: true, requestBody: init?.body });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'launch',
      udid: 'connected-udid',
      bundleId: 'ai.aglit.mobile',
    });

    expect(result.isError).toBe(false);
    expect((result._meta as any)?.result).toMatchObject({
      action: 'launch',
      success: true,
      launched: true,
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });
});
