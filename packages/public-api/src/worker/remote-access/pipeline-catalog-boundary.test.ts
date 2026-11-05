import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { Hono } from 'hono';
import { AuthorizationService } from '../../services/authorization-service';
import { registerRemoteAccessWorkerApp } from './worker-app';
import { REMOTE_PIPELINE_DEVICE_CATALOG_PATH, resolveRemoteRouteInputs } from './request-scope';

const app = new Hono();
registerRemoteAccessWorkerApp(app, { standalone: true });
const deviceId = 'dev-device';
const devDeviceKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
const devDevicePublicKey = devDeviceKey.export({ type: 'spki', format: 'pem' }).toString();
const devDeviceFingerprint = createHash('sha256')
  .update(devDeviceKey.export({ type: 'spki', format: 'der' }))
  .digest('hex');
const createKv = () => {
  const rows = new Map<string, string>();
  return {
    get: async (key: string, options?: unknown) => {
      const value = rows.get(key) ?? null;
      return value && (options === 'json' || typeof options === 'object') ? JSON.parse(value) : value;
    },
    put: async (key: string, value: string) => { rows.set(key, value); },
    delete: async (key: string) => { rows.delete(key); },
    list: async () => ({ keys: [], list_complete: true }),
  };
};
const createEnv = () => ({
  USER_REGISTRY: createKv(), EMAIL_TO_USER_ID: createKv(), USER_SESSIONS: createKv(),
  USER_TUNNELS: createKv(), SCOPED_REMOTE_DEVICES: createKv(),
  SUBDOMAIN_REGISTRY: createKv(), SUBSCRIPTION_REGISTRY: createKv(),
  SESSION_HMAC_SECRET: 'catalog-boundary-test-key',
  ENVIRONMENT: 'development', DOMAIN_NAME: 'aglit.ai',
  DEV_REMOTE_ACCESS_DEVICE_ID: deviceId, DEV_VITE_SERVER_URL: 'http://127.0.0.1:5174',
  TEAM_ACCESS_STATE: { idFromName: (name: string) => name,
    get: () => ({ directory: async () => [] }) },
  PASSKEY_STATE: { idFromName: (name: string) => name,
    get: () => ({ fetch: async () => Response.json({ enabled: false, allowed: true, count: 0, version: '1' }) }) },
});
async function cookieFor(env: ReturnType<typeof createEnv>, userId: string) {
  const service = new AuthorizationService(env.USER_SESSIONS as never, {
    sessionSigningKey: env.SESSION_HMAC_SECRET,
  });
  const session = await service.createSession({ id: userId, email: `${userId}@example.invalid` } as never);
  return `aglit_session_id=${service.toSessionCookieValue(session)}`;
}

test('account pipeline discovery ignores a stale selected device, while unscoped remote route is retired', async () => {
  const env = createEnv(), cookie = await cookieFor(env, 'owner');
  const selectedCookie = `${cookie}; aglit_chat_device_id=stale-device`;
  const scope = resolveRemoteRouteInputs(new Request(`https://pipelines.aglit.ai${REMOTE_PIPELINE_DEVICE_CATALOG_PATH}`, {
    headers: { cookie: selectedCookie },
  }));
  assert.equal(scope.target.deviceId, null);
  const catalog = await app.request(`https://pipelines.aglit.ai${REMOTE_PIPELINE_DEVICE_CATALOG_PATH}`, {
    headers: { cookie: selectedCookie },
  }, env as never);
  assert.equal(catalog.status, 200);
  assert.equal(catalog.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await catalog.json(), {
    authenticatedEmail: 'owner@example.invalid', transport: 'device-encrypted', devices: [],
  });
  const queried = await app.request(`https://pipelines.aglit.ai${REMOTE_PIPELINE_DEVICE_CATALOG_PATH}?unexpected=1`, {
    headers: { cookie },
  }, env as never);
  assert.equal(queried.status, 400);
  const retired = await app.request('https://pipelines.aglit.ai/remote-access/api/pipelines', {
    headers: { cookie: selectedCookie },
  }, env as never);
  assert.equal(retired.status, 410);
  assert.deepEqual(await retired.json(), { error: 'encrypted_device_route_required' });
});

test('standalone Vite source requires the enrolled development device owner', async t => {
  const env = createEnv();
  await env.SCOPED_REMOTE_DEVICES.put(`workspace-device:global:device:${deviceId}`, JSON.stringify({
    deviceId, ownerUserId: 'owner', publicKey: 'legacy-unverified-key',
    publicKeyFingerprint: 'a'.repeat(64),
  }));
  const ownerCookie = await cookieFor(env, 'owner');
  const fetched: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    fetched.push(String(input));
    return new Response('private source');
  });
  const path = 'https://console.aglit.ai/@fs/src/private.ts';
  const legacy = await app.request(path, { headers: { cookie: ownerCookie } }, env as never);
  assert.equal(legacy.status, 403);
  assert.deepEqual(fetched, []);
  await env.SCOPED_REMOTE_DEVICES.put(`workspace-device:global:device:${deviceId}`, JSON.stringify({
    deviceId, ownerUserId: 'owner', publicKey: devDevicePublicKey,
    publicKeyFingerprint: devDeviceFingerprint, enabled: true,
  }));
  const denied = await app.request(path, { headers: { cookie: await cookieFor(env, 'other') } }, env as never);
  assert.equal(denied.status, 403);
  assert.deepEqual(fetched, []);
  const permitted = await app.request(path, { headers: { cookie: ownerCookie } }, env as never);
  assert.equal(permitted.status, 200);
  assert.equal(await permitted.text(), 'private source');
  assert.deepEqual(fetched, ['http://127.0.0.1:5174/@fs/src/private.ts']);
});
