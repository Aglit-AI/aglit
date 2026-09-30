import { Hono } from 'hono';
import { createModelsWorker } from '../models-worker';
import { createRealtimeCallBody } from '../realtime-call';

const offer = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n';
describe('OAuth realtime offer boundary', () => {
  it.each([
    {},
    { sdp: 'not SDP' },
    { sdp: offer, session: { instructions: 'override' } },
    { sdp: offer, access_token: 'credential' },
    { sdp: 'v=0\n' + 'x'.repeat(65536) },
  ])('rejects malformed offers and upstream configuration overrides', body => {
    expect(() => createRealtimeCallBody(body)).toThrow();
  });
  it('creates a client-delegated call without accepting browser credentials', () => {
    const body = JSON.parse(new TextDecoder().decode(createRealtimeCallBody({ sdp: offer })));
    expect(body.sdp).toBe(offer);
    expect(body.session.delegation).toEqual({ type: 'client' });
    expect(body).not.toHaveProperty('access_token');
  });
  it('requires consolidated authentication before call creation', async () => {
    const app = new Hono();
    app.route(
      '/api/models',
      createModelsWorker({
        requireAuth: async context => context.json({ error: 'Sign in required' }, 401),
      })
    );
    const response = await app.request('/api/models/voice/realtime', {
      method: 'POST',
      body: JSON.stringify({ sdp: offer }),
    });
    expect(response.status).toBe(401);
  });
  it('denies authenticated users outside the model allowlist before dispatch', async () => {
    const app = new Hono();
    app.route(
      '/api/models',
      createModelsWorker({
        requireAuth: async (context: any, next: () => Promise<void>) => {
          context.set('authenticatedUser', { id: 'test-user', email: 'outside@example.test' });
          await next();
        },
      })
    );
    const response = await app.request(
      '/api/models/voice/realtime',
      {
        method: 'POST',
        body: JSON.stringify({ sdp: offer }),
      },
      { MODEL_COMPANY_ALLOWLIST: { get: async () => null } }
    );
    expect(response.status).toBe(403);
  });
});
