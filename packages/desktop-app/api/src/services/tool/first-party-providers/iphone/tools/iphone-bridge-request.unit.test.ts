import {
  normalizeBridgeUrl,
  prepareDevClientUrl,
  requestIphoneBridge,
} from './iphone-bridge-request';

describe('iPhone bridge request boundary', () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN;

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN;
    else process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN = originalToken;
    jest.useRealTimers();
  });

  it('preserves authenticated JSON input and returns the bridge result', async () => {
    process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN = 'sanitized-fixture';
    global.fetch = jest.fn(async () => ({
      ok: true,
      text: async () => JSON.stringify({ ok: true, verified: true }),
    })) as unknown as typeof fetch;
    const body = { action: 'set-value', udid: 'fixture-udid', text: 'fixture' };
    await expect(
      requestIphoneBridge('http://bridge.invalid', 'POST', '/mobile-action', body)
    ).resolves.toEqual({ ok: true, verified: true });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(
      'http://bridge.invalid/mobile-action',
      expect.objectContaining({
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer sanitized-fixture' },
        body: JSON.stringify(body),
        signal: expect.any(AbortSignal),
      })
    );
  });

  it('preserves denial and never retries rejected input', async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 403,
      text: async () => JSON.stringify({ error: 'fixture access denied' }),
    })) as unknown as typeof fetch;
    await expect(
      requestIphoneBridge('http://bridge.invalid', 'POST', '/mobile-action', { action: 'tap' })
    ).rejects.toThrow('fixture access denied');
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('reports ambiguous timed-out input without replay and clears the timer', async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn(
      (_url, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('fixture aborted');
            error.name = 'AbortError';
            reject(error);
          });
        })
    ) as unknown as typeof fetch;
    const outcome = requestIphoneBridge(
      'http://bridge.invalid',
      'POST',
      '/mobile-action',
      { action: 'tap' },
      { timeoutMs: 1000 }
    );
    const assertion = expect(outcome).rejects.toThrow(
      'Input outcome is unknown and was not replayed'
    );
    await jest.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps response-body timeout protection for read-only source requests', async () => {
    jest.useFakeTimers();
    global.fetch = jest.fn(async (_url, init?: RequestInit) => ({
      ok: true,
      text: () =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('fixture body aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
    })) as unknown as typeof fetch;
    const outcome = requestIphoneBridge(
      'http://bridge.invalid',
      'POST',
      '/mobile-action',
      { action: 'source' },
      { timeoutMs: 1000 }
    );
    const assertion = expect(outcome).rejects.toThrow(
      'Host iOS bridge POST /mobile-action timed out after 1000ms'
    );
    await jest.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('retains non-JSON bridge failures and GET requests without invented bodies', async () => {
    delete process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN;
    global.fetch = jest.fn(async () => ({
      ok: true,
      text: async () => 'fixture failure',
    })) as unknown as typeof fetch;
    await expect(requestIphoneBridge('http://bridge.invalid', 'GET', '/devices')).resolves.toEqual({
      ok: false,
      error: 'fixture failure',
    });
    expect(global.fetch).toHaveBeenCalledWith(
      'http://bridge.invalid/devices',
      expect.objectContaining({
        headers: {},
        body: undefined,
      })
    );
  });

  it('preserves development URL preparation and rejects an absent bridge', () => {
    expect(() => normalizeBridgeUrl(undefined)).toThrow('No host iOS bridge is configured');
    expect(normalizeBridgeUrl(' http://bridge.invalid/ ')).toBe('http://bridge.invalid');
    const url = new URL(prepareDevClientUrl('http://bridge.invalid/?existing=keep'));
    expect(url.searchParams.get('existing')).toBe('keep');
    expect(url.searchParams.get('disableOnboarding')).toBe('1');
    expect(url.searchParams.get('lazy')).toBe('false');
  });
});
