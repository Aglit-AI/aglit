import { MeshyService } from '../meshy-service';

describe('MeshyService', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('supports Meshy OpenAPI routes under the 3P proxy namespace', () => {
    const service = new MeshyService({ MESHY_API_KEY: 'msy_test' });

    expect(service.supports('/meshy/openapi/v1/text-to-image')).toBe(true);
    expect(service.supports('/meshy/openapi/v1/image-to-image/task-123')).toBe(true);
    expect(service.supports('/meshy/openapi/v2/text-to-3d')).toBe(true);
    expect(service.supports('/openapi/v1/text-to-image')).toBe(false);
    expect(service.supports('/meshy/internal/admin')).toBe(false);
  });

  it('forwards supported requests with the server-side Meshy API key', async () => {
    const fetchMock = jest.fn(async () =>
      Response.json(
        { result: 'task-123' },
        { headers: { 'x-request-id': 'req-123', 'content-type': 'application/json' } }
      )
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    const service = new MeshyService({
      MESHY_API_KEY: 'msy_secret',
      MESHY_API_BASE_URL: 'https://mesh.test',
    });
    const response = await service.handle(
      new Request('https://3p-api.test/meshy/openapi/v1/text-to-image', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      }),
      new TextEncoder().encode('{"prompt":"cat"}').buffer
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: 'task-123' });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://mesh.test/openapi/v1/text-to-image',
      expect.objectContaining({
        method: 'POST',
        body: expect.any(ArrayBuffer),
      })
    );
    const fetchCalls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    const forwardedInit = fetchCalls[0]?.[1];
    expect(forwardedInit).toBeDefined();
    const forwardedHeaders = forwardedInit!.headers as Headers;
    expect(forwardedHeaders.get('authorization')).toBe('Bearer msy_secret');
    expect(forwardedHeaders.get('content-type')).toBe('application/json');
  });
});
