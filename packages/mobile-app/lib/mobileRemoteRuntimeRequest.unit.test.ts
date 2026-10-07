/// <reference types="jest" />
import { createMobileRemoteRuntimeRequester } from './mobileRemoteRuntimeRequest';

jest.mock('@aglit-ai/public-api-client', () => ({
  isRemoteSessionSetupRequiredReason: (reason: string) =>
    ['client_key_mismatch', 'e2e_decrypt_failed', 'no_encryption_key'].includes(reason),
}));

describe('mobile encryption recovery', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const create = (
    repair: (reason?: string) => Promise<boolean>,
    refresh = jest.fn(async () => {})
  ) => {
    let key = 'old';
    const prepare = jest.fn(body => ({
      headers: { Signature: key },
      jsonBody: { key, body },
    }));
    const client = createMobileRemoteRuntimeRequester({
      client: { url: () => 'https://authorized.example/voice' },
      prepareRemoteSessionRequest: prepare,
      parseRemoteJsonResponse: response => response.json(),
      refreshAccessTokenSafely: refresh,
      repairRemoteSessionAuth: async reason => {
        const repaired = await repair(reason);
        if (repaired) key = 'new';
        return repaired;
      },
    });
    return { client, prepare, refresh };
  };
  it('repairs legacy decrypt rejection and re-encrypts the original request once', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(reply({ error: 'Encrypted payload could not be decrypted' }, 400))
      .mockResolvedValueOnce(reply({ success: true }));
    globalThis.fetch = fetcher;
    const repair = jest.fn(async () => true);
    const { client } = create(repair);
    const result = await client.requestJson('/voice', {
      method: 'POST',
      body: { clientMessageId: 'stable-turn' },
      encrypt: true,
    });
    expect(result.data).toEqual({ success: true });
    expect(repair).toHaveBeenCalledWith('e2e_decrypt_failed');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      key: 'old',
      body: { clientMessageId: 'stable-turn' },
    });
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
      key: 'new',
      body: { clientMessageId: 'stable-turn' },
    });
  });
  it('repairs a recognized key mismatch before unrelated public token refresh', async () => {
    globalThis.fetch = jest
      .fn()
      .mockResolvedValueOnce(reply({ reason: 'client_key_mismatch' }, 401))
      .mockResolvedValueOnce(reply({ success: true }));
    const { client, refresh } = create(
      async () => true,
      jest.fn(async () => {
        throw new Error('public refresh unavailable');
      })
    );
    expect((await client.requestJson('/voice')).data).toEqual({
      success: true,
    });
    expect(refresh).not.toHaveBeenCalled();
  });
  it('refreshes public auth for a 401 without a remote repair reason', async () => {
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(reply({ error: 'Unauthorized' }, 401))
      .mockResolvedValueOnce(reply({ success: true }));
    globalThis.fetch = fetcher;
    const repair = jest.fn(async () => true);
    const { client, refresh } = create(repair);
    expect((await client.requestJson('/voice')).data).toEqual({ success: true });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(repair).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('shares one pending key repair between concurrent requests', async () => {
    let release!: (value: boolean) => void;
    const pending = new Promise<boolean>(resolve => {
      release = resolve;
    });
    const repair = jest.fn(() => pending);
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce(reply({ reason: 'client_key_mismatch' }, 400))
      .mockResolvedValueOnce(reply({ reason: 'client_key_mismatch' }, 400))
      .mockImplementation(async () => reply({ success: true }));
    globalThis.fetch = fetcher;
    const { client } = create(repair);
    const first = client.requestJson('/voice');
    const second = client.requestJson('/voice');
    // Both requests have consumed their first response before the repair resolves.
    while (fetcher.mock.calls.length < 2 || repair.mock.calls.length < 1)
      await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    release(true);
    expect((await Promise.all([first, second])).every(result => result.response.ok)).toBe(true);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('keeps failed repair bounded and never sends an unsigned fallback', async () => {
    const fetcher = jest.fn(async () =>
      reply({ error: 'Encrypted payload could not be decrypted' }, 400)
    );
    globalThis.fetch = fetcher;
    const repair = jest.fn(async () => false);
    const { client } = create(repair);
    expect(
      (await client.requestJson('/voice', { method: 'POST', encrypt: true })).response.status
    ).toBe(400);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('stops after one repair if the server still rejects the key', async () => {
    const fetcher = jest.fn(async () => reply({ reason: 'client_key_mismatch' }, 400));
    globalThis.fetch = fetcher;
    const repair = jest.fn(async () => true);
    const { client } = create(repair);
    expect((await client.requestJson('/voice')).response.status).toBe(400);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('preserves ordinary authorization and validation failures', async () => {
    const repair = jest.fn(async () => true);
    globalThis.fetch = jest.fn(async () => reply({ error: 'Invalid voice input' }, 400));
    const { client } = create(repair);
    expect((await client.requestJson('/voice')).response.status).toBe(400);
    expect(repair).not.toHaveBeenCalled();
  });
});
