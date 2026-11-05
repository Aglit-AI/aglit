import { CartesiaService, type CartesiaProxyEnv } from './third-party-api/cartesia-service';
import { MeshyService, type MeshyProxyEnv } from './third-party-api/meshy-service';
import { XaiService, type XaiProxyEnv } from './third-party-api/xai-service';
import {
  verifyThirdPartyDeviceRequest,
  type ThirdPartyDeviceAuthEnv,
} from './third-party-api/device-signature-auth';
import type { R2Bucket } from '@cloudflare/workers-types';

type ThirdPartyAPIWorkerEnv = CartesiaProxyEnv &
  MeshyProxyEnv &
  XaiProxyEnv &
  ThirdPartyDeviceAuthEnv & {
    ENVIRONMENT?: string;
    AGLIT_ARTIFACTS?: R2Bucket;
  };

const sha256Hex = async (value: ArrayBuffer): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', value);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
};

const jsonError = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status });

const withCors = (response: Response): Response => {
  const headers = new Headers(response.headers);
  headers.set('access-control-allow-origin', '*');
  headers.set('access-control-allow-methods', 'GET, POST, DELETE, OPTIONS');
  headers.set(
    'access-control-allow-headers',
    [
      'authorization',
      'content-type',
      'cartesia-version',
      'x-aglit-device-id',
      'x-aglit-request-timestamp',
      'x-aglit-request-nonce',
      'x-aglit-signed-path',
      'x-aglit-body-sha256',
      'x-aglit-signature-version',
      'x-aglit-signature-algorithm',
      'x-aglit-request-signature',
    ].join(', ')
  );
  headers.set(
    'access-control-expose-headers',
    'cartesia-request-id, request-id, x-aglit-third-party-api-worker'
  );
  headers.set('x-aglit-third-party-api-worker', '3papiworker');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
};

export default {
  async fetch(request: Request, env: ThirdPartyAPIWorkerEnv): Promise<Response> {
    try {
      if (request.method === 'OPTIONS') {
        return withCors(new Response(null, { status: 204 }));
      }

      const url = new URL(request.url);
      if (url.pathname === '/health') {
        return withCors(
          Response.json({
            ok: true,
            worker: '3PAPIWorker',
            services: ['cartesia', 'meshy', 'xai'],
            cartesiaConfigured: Boolean(env.CARTESIA_API_KEY?.trim()),
            meshyConfigured: Boolean(env.MESHY_API_KEY?.trim()),
            xaiConfigured: Boolean(
              env.XAI_API_KEY?.trim() ||
                env.XAI_OAUTH_TOKEN?.trim() ||
                env.XAI_OAUTH_REFRESH_TOKEN?.trim()
            ),
          })
        );
      }

      const services = [
        new CartesiaService(env),
        new MeshyService(env),
        new XaiService(env),
      ];
      const service = services.find(candidate => candidate.supports(url.pathname));
      if (!service) {
        return withCors(
          jsonError(404, 'third_party_route_not_found', '3P API route is not supported.')
        );
      }

      const body = request.method === 'GET' || request.method === 'HEAD'
        ? new ArrayBuffer(0)
        : await request.arrayBuffer();
      const bodySha256 = await sha256Hex(body);
      const auth = await verifyThirdPartyDeviceRequest({
        request,
        bodySha256,
        expectedPath: `${url.pathname}${url.search}`,
        env,
      });
      if (!auth.ok) {
        return withCors(jsonError(auth.status, auth.code, auth.message));
      }

      if (!env.AGLIT_ARTIFACTS) {
        return withCors(jsonError(503, 'replay_protection_unavailable', 'Device request replay protection is unavailable.'));
      }
      try {
        const nonce = request.headers.get('x-aglit-request-nonce')?.trim() ?? '';
        const nonceKey = await sha256Hex(
          new TextEncoder().encode(JSON.stringify([auth.deviceId, nonce])).buffer as ArrayBuffer
        );
        const claimed = await env.AGLIT_ARTIFACTS.put(`third-party-api/nonces/${nonceKey}`, '1', {
          onlyIf: { etagDoesNotMatch: '*' },
        });
        if (!claimed) {
          return withCors(jsonError(409, 'device_signature_replayed', 'Device request signature was already used.'));
        }
      } catch {
        return withCors(jsonError(503, 'replay_protection_unavailable', 'Device request replay protection is unavailable.'));
      }

      const response = await service.handle(request, body);
      return withCors(response);
    } catch (error) {
      console.error('[3PAPIWorker] Request failed', {
        message: error instanceof Error ? error.message : String(error),
      });
      return withCors(
        jsonError(500, 'third_party_api_worker_error', '3P API worker request failed.')
      );
    }
  },
};
