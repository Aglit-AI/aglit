import { describe, expect, it } from '@jest/globals';
import { Hono } from 'hono';

import userManagementApp, {
  createAuthenticatedPublicApiWorkerDependencies,
  createPushNotificationManagementWorkerDependencies,
} from '../user-management-worker';
import { createPushNotificationManagementWorker } from '../push-notification-management-worker';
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
