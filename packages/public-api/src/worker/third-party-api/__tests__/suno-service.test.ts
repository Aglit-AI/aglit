import { SunoService } from '../suno-service';

describe('SunoService', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('supports Suno web API routes under the 3P proxy namespace', () => {
    const service = new SunoService({ SUNO_BEARER_TOKEN: 'suno_test' });

    expect(service.supports('/suno/api/billing/info/')).toBe(true);
    expect(service.supports('/suno/api/feed/v2')).toBe(true);
    expect(service.supports('/suno/api/feed/v3')).toBe(true);
    expect(service.supports('/suno/api/uploads/audio/')).toBe(true);
    expect(service.supports('/suno/api/uploads/audio/upload-123/upload-finish/')).toBe(true);
    expect(service.supports('/suno/api/uploads/audio/upload-123/initialize-clip/')).toBe(true);
    expect(service.supports('/suno/api/gen/clip-123/set_metadata/')).toBe(true);
    expect(service.supports('/suno/api/generate/v2/')).toBe(true);
    expect(service.supports('/suno/api/generate/v2-web/')).toBe(true);
    expect(service.supports('/api/feed/v2')).toBe(false);
    expect(service.supports('/suno/internal/admin')).toBe(false);
  });

  it('forwards supported requests with a configured Suno bearer token', async () => {
    const fetchMock = jest.fn(async () =>
      Response.json(
        { clips: [{ id: 'clip-123' }] },
        { headers: { 'x-request-id': 'req-123', 'content-type': 'application/json' } }
      )
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = new SunoService({
      SUNO_BEARER_TOKEN: 'suno_secret',
      SUNO_API_BASE_URL: 'https://suno.test/api',
      SUNO_WEB_API_BASE_URL: 'https://suno-web.test/api',
      SUNO_DEVICE_ID: 'device-123',
    });
    const response = await service.handle(
      new Request('https://3p-api.test/suno/api/generate/v2-web/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      }),
      new TextEncoder().encode('{"prompt":"cat"}').buffer
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ clips: [{ id: 'clip-123' }] });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://suno-web.test/api/generate/v2-web/',
      expect.objectContaining({
        method: 'POST',
        body: expect.any(ArrayBuffer),
      })
    );
    const forwardedInit = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]?.[1];
    expect((forwardedInit.headers as Headers).get('authorization')).toBe('Bearer suno_secret');
    expect((forwardedInit.headers as Headers).get('content-type')).toBe('application/json');
    expect((forwardedInit.headers as Headers).get('device-id')).toBe('device-123');
  });

  it('mints a Clerk JWT from SUNO_COOKIE before forwarding requests', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        Response.json({ response: { lastActiveSessionId: 'session_123' } })
      )
      .mockResolvedValueOnce(Response.json({ jwt: 'fresh_suno_jwt' }))
      .mockResolvedValueOnce(Response.json({ total_credits_left: 50 }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = new SunoService({
      SUNO_COOKIE: '__client=client-secret; __session=session-secret',
      SUNO_BEARER_TOKEN: 'stale_suno_jwt',
      SUNO_AUTH_BASE_URL: 'https://auth.test/v1/client',
      SUNO_API_BASE_URL: 'https://suno.test/api',
    });
    const response = await service.handle(
      new Request('https://3p-api.test/suno/api/billing/info/', { method: 'GET' }),
      new ArrayBuffer(0)
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ total_credits_left: 50 });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://auth.test/v1/client?__clerk_api_version=2025-11-10&_clerk_js_version=5.117.0',
      expect.objectContaining({ method: 'GET' })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'https://auth.test/v1/client/sessions/session_123/tokens?__clerk_api_version=2025-11-10&_clerk_js_version=5.117.0',
      expect.objectContaining({ method: 'POST' })
    );
    const clientInit = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]?.[1];
    expect((clientInit.headers as Record<string, string>).authorization).toBe('client-secret');
    const forwardedInit = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[2]?.[1];
    expect((forwardedInit.headers as Headers).get('authorization')).toBe('Bearer fresh_suno_jwt');
    expect((forwardedInit.headers as Headers).get('cookie')).toBe(
      '__client=client-secret; __session=session-secret'
    );
  });
});
