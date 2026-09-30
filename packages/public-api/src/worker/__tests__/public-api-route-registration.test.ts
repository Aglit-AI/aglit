import { describe, expect, it, jest } from '@jest/globals';
import { Hono } from 'hono';

import userManagementApp, {
  createAuthenticatedPublicApiWorkerDependencies,
  createPushNotificationManagementWorkerDependencies,
} from '../user-management-worker';
import {
  createPushNotificationManagementWorker,
  hashPushEncryptedAssetToken,
} from '../push-notification-management-worker';
import publicApiWorker from '../public-api-worker';
import { createDesktopReleaseWorker } from '../desktop-release-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const normalizeRouteKey = (method: string, path: string): string =>
  `${method.toUpperCase()} ${path}`;
const app = new Hono();
const pushNotificationManagementApp = createPushNotificationManagementWorker(
  createPushNotificationManagementWorkerDependencies()
);
const desktopReleaseApp = createDesktopReleaseWorker(
  createAuthenticatedPublicApiWorkerDependencies()
);

app.route('/', userManagementApp);
app.route('/', pushNotificationManagementApp);
app.route('/', desktopReleaseApp);
app.route('/api/users', userManagementApp);
app.route('/api/users', pushNotificationManagementApp);
app.route('/api/users', desktopReleaseApp);

describe('public api route registration', () => {
  it('serves a staged encrypted notification image without visiting the desktop', async () => {
    const assetId = '00000000-0000-4000-8000-000000000001';
    const token = 'random-capability-token-with-sufficient-length';
    const blob = {
      _aglitEncryptedBlob: true,
      mimeType: 'image/png',
      envelope: { ciphertext: 'encrypted' },
    };
    const pushDevices = createInMemoryKV();
    await pushDevices.put(
      `push-encrypted-asset:${assetId}`,
      JSON.stringify({ tokenHash: await hashPushEncryptedAssetToken(token), blob })
    );
    const capabilityFetch = jest.fn(async () => new Response('legacy desktop result'));
    const env = {
      ENVIRONMENT: 'production',
      PUSH_DEVICES: pushDevices,
      NOTIFICATION_CAPABILITIES: { fetch: capabilityFetch },
    } as any;
    const url = `https://console.aglit.ai/remote-access/api/notification-assets/${assetId}?deviceId=iris-device&workspaceId=demo-workspace&token=${token}`;
    const response = await publicApiWorker.request(url, {}, env);
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Aglit-Encrypted-Blob')).toBe('1');
    await expect(response.json()).resolves.toEqual(blob);
    expect(capabilityFetch).not.toHaveBeenCalled();
    const wrongToken = await publicApiWorker.request(`${url}x`, {}, env);
    expect(wrongToken.status).toBe(404);
    expect(capabilityFetch).not.toHaveBeenCalled();
    const legacyUrl = url.replace(assetId, '00000000-0000-4000-8000-000000000002');
    const legacyResponse = await publicApiWorker.request(legacyUrl, {}, env);
    expect(await legacyResponse.text()).toBe('legacy desktop result');
    expect(capabilityFetch).toHaveBeenCalledTimes(1);
  });

  it('does not register legacy top-level runtime paths', () => {
    const routeKeys = new Set(
      app.routes
        .filter(route => route.method.toUpperCase() !== 'ALL')
        .map(route => normalizeRouteKey(route.method, route.path))
    );

    expect(routeKeys.has('POST /api/users/me/agents/:agentId/tools/execute')).toBe(false);
    expect(routeKeys.has('GET /api/users/me/agents')).toBe(false);
  });

  it('lets desktop release routes use their own signed-device auth', async () => {
    const response = await app.request(
      'https://console.aglit.ai/api/users/me/desktop/releases/mac/latest-mac.yml',
      {
        headers: {
          'x-aglit-device-id': '6ff440cb793a8849',
        },
      },
      {
        USER_REGISTRY: createInMemoryKV(),
        EMAIL_TO_USER_ID: createInMemoryKV(),
        USER_SESSIONS: createInMemoryKV(),
        SUBSCRIPTION_REGISTRY: createInMemoryKV(),
        STRIPE_SECRET_KEY: 'sk_test_route_registration',
      }
    );

    await expect(response.json()).resolves.toMatchObject({
      code: 'missing_device_signature',
    });
  });
});
