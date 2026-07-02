import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Context, Next } from 'hono';

import { createPushNotificationManagementWorker } from '../push-notification-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

const createTestApp = () =>
  createPushNotificationManagementWorker({
    requireAuth: async (c: Context, next: Next) => {
      c.set('authenticatedUser', { id: 'user-1', email: 'user@example.com' });
      await next();
    },
    hashToken: async token => `hash-${token}`,
    generateDeviceId: () => 'generated-device',
    getExistingCreatedAt: async () => null,
    resolveFcmServiceAccount: () => null,
    resolveWebPushPublicKey: () => null,
    buildAPNsPayload: payload => ({ aps: { alert: { title: payload.title, body: payload.body } } }),
    sendAPNsNotification: jest.fn(async () => ({ success: true, statusCode: 200 })),
    sendFcmNotification: jest.fn(async () => ({ success: false, error: 'not configured' })),
    sendWebPushNotification: jest.fn(async () => ({ success: false, error: 'not configured' })),
    pushDevicePrefix: 'push-device:',
    pushUserDevicesPrefix: 'push-user-devices:',
    pushTokenToDevicePrefix: 'push-token:',
    pushLatestNotificationPrefix: 'push-latest-notification:',
  });

describe('createPushNotificationManagementWorker', () => {
  let env: { PUSH_DEVICES: ReturnType<typeof createInMemoryKV>; APNS_KEY: string; APNS_KEY_ID: string; APNS_TEAM_ID: string };

  beforeEach(() => {
    env = {
      PUSH_DEVICES: createInMemoryKV(),
      APNS_KEY: 'test-key',
      APNS_KEY_ID: 'test-key-id',
      APNS_TEAM_ID: 'test-team-id',
    };
  });

  it('records latest notification proof after successful APNs delivery', async () => {
    const app = createTestApp();
    await env.PUSH_DEVICES.put('push-user-devices:user-1', JSON.stringify(['device-1']));
    await env.PUSH_DEVICES.put(
      'push-device:user-1:device-1',
      JSON.stringify({
        deviceId: 'device-1',
        userEmail: 'user@example.com',
        pushToken: 'token-1',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'iPhone',
        deviceFingerprint: null,
        encryptionPublicKey: null,
        webPushKeys: null,
        appVersion: null,
        osVersion: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastNotificationAt: null,
        status: 'active',
      })
    );

    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: {
            type: 'session_completed',
            title: 'Done',
            body: 'The session finished',
            data: { sessionId: 'session-proof' },
          },
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      sent: 1,
      results: [{ deviceId: 'device-1', success: true }],
    });

    const latest = await env.PUSH_DEVICES.get('push-latest-notification:user-1', 'json');
    expect(latest).toEqual(
      expect.objectContaining({
        type: 'session_completed',
        title: 'Done',
        body: 'The session finished',
        data: { sessionId: 'session-proof' },
      })
    );
  });
});
