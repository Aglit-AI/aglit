import {
  createModelsWorker,
  isTransientModelWorkerResponse,
  removeUnsupportedInteractiveModelTools,
  shouldRetryTransientModelWorkerAttempt,
} from './models-worker';

describe('models worker transient response classification', () => {
  it.each([502, 503, 521, 522, 523])('retries transient HTTP %s', async status => {
    await expect(
      isTransientModelWorkerResponse(new Response('temporary', { status }))
    ).resolves.toBe(true);
  });

  it('retries explicit tunnel_unreachable responses', async () => {
    await expect(
      isTransientModelWorkerResponse(
        new Response(JSON.stringify({ error: 'tunnel_unreachable' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        })
      )
    ).resolves.toBe(true);
  });

  it.each([400, 401, 403, 404, 422, 504, 524])(
    'does not retry auth/model HTTP %s',
    async status => {
      await expect(
        isTransientModelWorkerResponse(new Response('rejected', { status }))
      ).resolves.toBe(false);
    }
  );

  it('retries only GET/HEAD origin lookups, never POST generation', () => {
    expect(shouldRetryTransientModelWorkerAttempt('GET', 1, 5, true)).toBe(true);
    expect(shouldRetryTransientModelWorkerAttempt('HEAD', 1, 5, true)).toBe(true);
    expect(shouldRetryTransientModelWorkerAttempt('POST', 1, 5, true)).toBe(false);
    expect(shouldRetryTransientModelWorkerAttempt('GET', 5, 5, true)).toBe(false);
  });
});

describe('models worker tool compatibility', () => {
  it('removes native request_user_input from responses requests while preserving other tools', () => {
    const body = new TextEncoder().encode(
      JSON.stringify({
        model: 'gpt-5.6',
        tools: [
          { type: 'function', name: 'request_user_input' },
          { type: 'function', name: 'mcp__aglit__p1_system' },
        ],
      })
    ).buffer;
    const sanitized = removeUnsupportedInteractiveModelTools(body, '/v1/responses');
    const parsed = JSON.parse(new TextDecoder().decode(sanitized!));

    expect(parsed.tools).toEqual([{ type: 'function', name: 'mcp__aglit__p1_system' }]);
  });

  it('leaves non-responses and malformed payloads unchanged', () => {
    const body = new TextEncoder().encode('{bad json').buffer;
    expect(removeUnsupportedInteractiveModelTools(body, '/v1/models')).toBe(body);
    expect(removeUnsupportedInteractiveModelTools(body, '/v1/responses')).toBe(body);
  });
});

describe('models worker managed gateway preflight', () => {
  it('accepts the authenticated POST without dispatching a model request', async () => {
    const requireAuth = async (context: any, next: () => Promise<void>) => {
      context.set('authenticatedUser', {
        id: 'owner',
        userId: 'owner',
        email: 'owner@aglit.ai',
        deviceId: 'device-1',
      });
      await next();
    };
    const app = createModelsWorker({ requireAuth } as Parameters<typeof createModelsWorker>[0]);

    const response = await app.request('/v1/preflight', { method: 'POST' }, {
      MODEL_COMPANY_ALLOWLIST: {
        get: async () => ({
          enabled: true,
          companies: [{ id: 'aglit.ai', name: 'Aglit' }],
        }),
      },
    } as any);

    expect(response.status).toBe(204);
    expect(response.headers.get('x-aglit-model-gateway-preflight')).toBe('ready');
  });
});
