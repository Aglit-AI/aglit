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

  it('lists devices through the bridge devices endpoint', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({ action: 'list' });

    expect(result.isError).toBe(false);
    expect(resultText(result)).toContain('1 device available');
    expect((result._meta as any)?.result).toMatchObject({
      action: 'list',
      success: true,
      devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
    });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(String((global.fetch as jest.Mock).mock.calls[0][0])).toContain('/devices');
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

  it('returns a tool error when the connected iPhone is locked and unlock fails', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      if (rawUrl.endsWith('/mobile-action')) {
        return textResponse({
          ok: false,
          error: 'Device is password protected. Please unlock and retry',
          note:
            'Passcode unlock requires WebDriverAgent or an iOS version with CoreDevice universal HID support.',
        });
      }
      return textResponse({ ok: false, error: `Unexpected URL ${rawUrl}` }, { status: 500 });
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'unlock',
      udid: 'connected-udid',
      passcode: '000000',
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('Device is password protected');
    expect((result._meta as any)?.result).toMatchObject({
      action: 'unlock',
      success: false,
      ok: false,
      error: 'Device is password protected. Please unlock and retry',
    });
  });

  it('returns a tool error when the host bridge request times out', async () => {
    global.fetch = jest.fn(async (url: string | URL | Request) => {
      const rawUrl = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
      if (rawUrl.endsWith('/devices')) {
        return textResponse({
          ok: true,
          devices: [{ udid: 'connected-udid', name: 'Aglit iPhone' }],
        });
      }
      const error = new Error('This operation was aborted');
      error.name = 'AbortError';
      throw error;
    }) as typeof fetch;

    const result = await new IphoneTool().execute({
      action: 'screenshot',
      udid: 'connected-udid',
    });

    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain('Host iOS bridge POST /screenshot timed out');
  });
});
