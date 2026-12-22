import { CartesiaService, type CartesiaProxyEnv } from './third-party-api/cartesia-service';
import { MeshyService, type MeshyProxyEnv } from './third-party-api/meshy-service';
import { XaiService, type XaiProxyEnv } from './third-party-api/xai-service';
import {
  verifyThirdPartyDeviceRequest,
  type ThirdPartyDeviceAuthEnv,
} from './third-party-api/device-signature-auth';
import { enrolledComputerIdentity } from './computer-identity';
import type { R2Bucket } from '@cloudflare/workers-types';

type ThirdPartyAPIWorkerEnv = CartesiaProxyEnv &
  MeshyProxyEnv &
  XaiProxyEnv &
  ThirdPartyDeviceAuthEnv & {
    ENVIRONMENT?: string;
    AGLIT_ARTIFACTS?: R2Bucket;
  };

// EFTO-1478: pin only Agle's Staging signing key for uncached narration.
const agleNarrationKeys = new Map([['8be24723-a29f-4067-b952-2bc195a435e7', `-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAkbd8ERJ1LUCvt9Ug+EMB
QUWNH2Go2nm78B2zsMgZE14pCQe6SDzsxo/GBsu94xqMPE+YGn5Zd1HPb3SEoMLT
iuMvnpOIGkO56GUdkKQjpiqvDvc+QdZhqB/cgMFQ9FyxhfStZq6xelP/gwOws0uv
pYazVPoTqUkou1vcJf4D1FNYgAU+9kG4A54Nec8xFo0TtP+rt4xnAKc/R7N+uPld
Rii+HORtwIsOcnxrMXA/xNXxMQUHpR3mZcZtVVmFUg4q8H504cilJLRhOsxIZprX
WR88fh+S4JIN1prKHdvtn348yEzHzFy/oDP6YOz53QUMrVn3Q+OWsJ3DZ9uD1xLq
t01rSrM6vYXL23Q6wMCOvxmq2zpDcZXIE0Q4WUgn/ORSDxoIAtgRTkQLjbZ6Z+vJ
s4u86ktpt1KwCbNj9xpw5r2vAPEjv2Sc5cmpP5fU/3ctTtl3cZuG9UQxILGLgE/+
Q8NhIbr0etPqxehNb8wJVNDmcDI41vi7NpOjEamCNydcy23rRkA/RrbLAlmZuyaw
tHuRPEGbH8AV8z+7mxd5D9aoTcLmT2KWJwYYzHBJrhoSOZagY3bvs/cuJlkCUAH8
d+gqDpYGxsqJ/sZBbDsfjDo6Ff3NegqqARNxLwlonqJWLZi0AEI8R/oCcL6KyvyI
wlKZC5vCAH/vtd0qwcMp+10CAwEAAQ==
-----END PUBLIC KEY-----`]]);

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

      const agleNarration = agleNarrationKeys.has(request.headers.get('x-aglit-device-id')?.trim() ?? '');
      if (agleNarration && (
        request.method !== 'POST' ||
        url.pathname !== '/cartesia/tts/bytes' ||
        url.search ||
        request.headers.get('cache-control')?.trim().toLowerCase() !== 'no-store'
      )) {
        return withCors(jsonError(403, 'narration_only', 'This device is restricted to private narration.'));
      }

      const body = request.method === 'GET' || request.method === 'HEAD'
        ? new ArrayBuffer(0)
        : await request.arrayBuffer();
      const bodySha256 = await sha256Hex(body);
      const auth = await verifyThirdPartyDeviceRequest({
        request,
        bodySha256,
        ...(agleNarration ? { trustedPublicKeys: agleNarrationKeys } : {}),
        expectedPath: `${url.pathname}${url.search}`,
        env,
      });
      if (!auth.ok) {
        console.warn('[3PAPIWorker] Request refused', {
          reason: auth.code, status: auth.status, method: request.method, path: url.pathname,
          deviceId: request.headers.get('x-aglit-device-id')?.trim() || null,
        });
        return withCors(jsonError(auth.status, auth.code, auth.message));
      }
      // Paid upstreams serve only a computer whose enrollment is currently enabled.
      if (!agleNarration && !(await enrolledComputerIdentity(env, auth.deviceId, { requireEnabled: true }))) {
        console.warn('[3PAPIWorker] Request refused', {
          reason: 'device_not_enabled', status: 403, method: request.method, path: url.pathname, deviceId: auth.deviceId,
        });
        return withCors(jsonError(403, 'device_not_enabled', 'This computer is not enabled for 3P API access.'));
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
      // Paid upstream use, attributed to the signing computer and its owner.
      console.log('[3PAPIWorker] Request served', {
        deviceId: auth.deviceId, ownerUserId: auth.ownerUserId ?? null,
        method: request.method, path: url.pathname, status: response.status,
      });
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
