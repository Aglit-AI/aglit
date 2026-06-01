import { XaiService } from '../xai-service';

describe('XaiService', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('supports xAI video routes under the 3P proxy namespace', () => {
    const service = new XaiService({ XAI_API_KEY: 'xai_test' });

    expect(service.supports('/xai/v1/videos/generations')).toBe(true);
    expect(service.supports('/xai/v1/videos/req-123')).toBe(true);
    expect(service.supports('/xai/v1/videos/edits')).toBe(true);
    expect(service.supports('/xai/v1/videos/extensions')).toBe(true);
    expect(service.supports('/v1/videos/generations')).toBe(false);
    expect(service.supports('/xai/internal/admin')).toBe(false);
  });

  it('forwards supported requests with the server-side xAI token', async () => {
    const fetchMock = jest.fn(async () =>
      Response.json(
        { request_id: 'video-123' },
        { headers: { 'x-request-id': 'req-123', 'content-type': 'application/json' } }
      )
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = new XaiService({
      XAI_OAUTH_TOKEN: 'oauth_secret',
      XAI_API_BASE_URL: 'https://xai.test/v1',
    });
    const response = await service.handle(
      new Request('https://3p-api.test/xai/v1/videos/generations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      }),
      new TextEncoder().encode('{"prompt":"cat"}').buffer
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ request_id: 'video-123' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://xai.test/v1/videos/generations',
      expect.objectContaining({
        method: 'POST',
        body: expect.any(ArrayBuffer),
      })
    );
    const fetchCalls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    const forwardedInit = fetchCalls[0]?.[1];
    expect(forwardedInit).toBeDefined();
    const forwardedHeaders = forwardedInit!.headers as Headers;
    expect(forwardedHeaders.get('authorization')).toBe('Bearer oauth_secret');
    expect(forwardedHeaders.get('content-type')).toBe('application/json');
  });

  it('refreshes OAuth credentials server-side before forwarding xAI requests', async () => {
    const fetchMock = jest
      .fn()
      .mockResolvedValueOnce(
        Response.json({ access_token: 'fresh_access_token' }, { headers: { 'content-type': 'application/json' } })
      )
      .mockResolvedValueOnce(
        Response.json(
          { request_id: 'video-123' },
          { headers: { 'x-request-id': 'req-123', 'content-type': 'application/json' } }
        )
      );
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = new XaiService({
      XAI_OAUTH_REFRESH_TOKEN: 'refresh_secret',
      XAI_OAUTH_CLIENT_ID: 'client-id',
      XAI_OAUTH_TOKEN_URL: 'https://auth.test/token',
      XAI_API_BASE_URL: 'https://xai.test/v1',
    });
    const response = await service.handle(
      new Request('https://3p-api.test/xai/v1/videos/generations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      }),
      new TextEncoder().encode('{"prompt":"cat"}').buffer
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'https://auth.test/token',
      expect.objectContaining({
        method: 'POST',
        body: 'grant_type=refresh_token&refresh_token=refresh_secret&client_id=client-id',
      })
    );
    const forwardedInit = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[1]?.[1];
    expect((forwardedInit.headers as Headers).get('authorization')).toBe('Bearer fresh_access_token');
  });
});
