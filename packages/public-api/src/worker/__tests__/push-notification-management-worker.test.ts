import type { DurableObjectState } from '@cloudflare/workers-types';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Context, MiddlewareHandler, Next } from 'hono';

import { UserNotificationEventState } from '../notification-event-state';
import { createPushNotificationManagementWorker } from '../push-notification-management-worker';
import { createInMemoryKV } from './helpers/in-memory-kv';

type SendAPNsNotification = (
  env: unknown,
  deviceToken: string,
  payload: Record<string, unknown>,
  apnsEnvironment?: 'development' | 'production' | null
) => Promise<{ success: boolean; statusCode?: number; error?: string }>;

const createTestApp = (
  sendAPNsNotification?: SendAPNsNotification,
  requireAuth: MiddlewareHandler = async (c: Context, next: Next) => {
    c.set('authenticatedUser', { id: 'user-1', email: 'user@example.com' });
    await next();
  }
) =>
  createPushNotificationManagementWorker({
    requireAuth,
    hashToken: async token => `hash-${token}`,
    generateDeviceId: () => 'generated-device',
    getExistingCreatedAt: async () => null,
    resolveAuthorizedNotificationRecipients: async (_env, authenticatedUser, recipientEmails) => {
      const selfRecipient =
        authenticatedUser?.id && authenticatedUser?.email
          ? [{ userId: authenticatedUser.id, email: authenticatedUser.email }]
          : [];
      if (!recipientEmails || recipientEmails.length === 0) {
        return selfRecipient;
      }
      return recipientEmails.includes('teammate@example.com')
        ? [...selfRecipient, { userId: 'user-2', email: 'teammate@example.com' }]
        : [];
    },
    resolveFcmServiceAccount: () => null,
    resolveWebPushPublicKey: () => null,
    buildAPNsPayload: payload => ({
      aps: { alert: { title: payload.title, body: payload.body } },
    }),
    sendAPNsNotification:
      sendAPNsNotification ?? jest.fn(async () => ({ success: true, statusCode: 200 })),
    sendFcmNotification: jest.fn(async () => ({
      success: false,
      error: 'not configured',
    })),
    sendWebPushNotification: jest.fn(async () => ({
      success: false,
      error: 'not configured',
    })),
    pushDevicePrefix: 'push-device:',
    pushUserDevicesPrefix: 'push-user-devices:',
    pushTokenToDevicePrefix: 'push-token:',
    pushLatestNotificationPrefix: 'push-latest-notification:',
  });

describe('createPushNotificationManagementWorker', () => {
  it('stores audit in the user object without KV audit writes or lists and preserves history', async () => {
    const kv = createInMemoryKV();
    const values = new Map<string, unknown>();
    let ready: Promise<unknown>;
    const state = new UserNotificationEventState(
      {
        storage: {
          get: async (key: string) => values.get(key),
          put: async (key: string, value: unknown) => {
            values.set(key, value);
          },
          setAlarm: async () => {},
        },
        blockConcurrencyWhile: (fn: () => Promise<unknown>) => {
          ready = fn();
          return ready;
        },
      } as unknown as DurableObjectState,
      { PUSH_DEVICES: kv } as never
    );
    await ready!;
    const idFromName = jest.fn((id: string) => id);
    const testEnv = {
      PUSH_DEVICES: kv,
      USER_NOTIFICATION_EVENTS: {
        idFromName,
        get: () => ({
          fetch: (url: string, init?: RequestInit) => state.fetch(new Request(url, init)),
        }),
      },
    };
    const list = jest.spyOn(kv, 'list');
    const put = jest.spyOn(kv, 'put');
    const get = jest.spyOn(kv, 'get');
    const app = createTestApp();
    const send = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: { type: 'task_created', title: 'Task', body: 'Created' },
        }),
      },
      testEnv
    );
    expect(send.status).toBe(200);
    expect(list).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(idFromName).toHaveBeenCalledWith('user-1');
    const history = await app.request('/me/push/notifications', {}, testEnv);
    expect(await history.json()).toMatchObject({
      success: true,
      notifications: [{ title: 'Task', outcome: 'no_devices' }],
    });
    list.mockClear();
    get.mockClear();
    expect((await app.request('/me/push/notifications', {}, testEnv)).status).toBe(200);
    expect(list).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1); // Recovery marker, instead of 50 audit records.
  });

  it('retains a KV audit and recovery marker if the object is unavailable without repeating delivery', async () => {
    const kv = createInMemoryKV();
    const testEnv = {
      PUSH_DEVICES: kv,
      USER_NOTIFICATION_EVENTS: {
        idFromName: (id: string) => id,
        get: () => ({ fetch: async () => new Response(null, { status: 503 }) }),
      },
    };
    const app = createTestApp();
    const send = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: { type: 'task_created', title: 'Task', body: 'Created' },
        }),
      },
      testEnv
    );
    expect(send.status).toBe(200);
    expect(await kv.get('push-notification-audit-fallback:user-1')).toEqual(expect.any(String));
    const history = await app.request('/me/push/notifications', {}, testEnv);
    expect(await history.json()).toMatchObject({
      success: true,
      notifications: [{ title: 'Task' }],
    });
  });

  it('ignores workspace ID metadata for a signed device notification', async () => {
    const kv = createInMemoryKV();
    const app = createTestApp(undefined, async (c: Context, next: Next) => {
      c.set('authenticatedUser', { id: 'user-1', email: 'user@example.com' });
      c.set('managedDeviceAuth', { ok: true, deviceId: 'ecc0ab8810cb1ebf' });
      await next();
    });
    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: {
            type: 'task_created',
            title: 'Task',
            body: 'Created',
            data: { workspaceId: 'other' },
          },
        }),
      },
      { PUSH_DEVICES: kv }
    );
    expect(response.status).toBe(200);
  });
  it('rejects mixed source agents before recipient lookup or delivery', async () => {
    const send = jest.fn<SendAPNsNotification>(async () => ({ success: true }));
    const app = createTestApp(send);
    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          perDevicePayloads: ['aglit-miki-agent', 'miki-lucas-agent'].map(agentId => ({
            deviceId: agentId,
            payload: { type: 'todo_completed', title: 'Todo', body: 'Done', data: { agentId } },
          })),
        }),
      },
      env
    );
    expect(response.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
  it('merges partial settings and rejects unknown inputs before writing', async () => {
    const kv = createInMemoryKV();
    const testEnv = { PUSH_DEVICES: kv };
    const app = createTestApp();
    const put = (preferences: unknown) =>
      app.request(
        '/me/push/preferences',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ preferences }),
        },
        testEnv
      );
    expect((await put({ taskCreated: false })).status).toBe(200);
    expect((await put({ notificationsFromICs: false })).status).toBe(200);
    const before = await (await app.request('/me/push/preferences', {}, testEnv)).json();
    expect(before).toMatchObject({
      preferences: {
        taskCreated: false,
        notificationsFromICs: false,
        notificationsFromManagers: true,
        crossAgentCommunication: true,
      },
    });
    expect((await put({ spoofedRole: 'manager' })).status).toBe(400);
    expect((await put({ crossAgentCommunication: 'false' })).status).toBe(400);
    expect(await (await app.request('/me/push/preferences', {}, testEnv)).json()).toEqual(before);
  });
  let env: {
    PUSH_DEVICES: ReturnType<typeof createInMemoryKV>;
    APNS_KEY: string;
    APNS_KEY_ID: string;
    APNS_TEAM_ID: string;
  };

  beforeEach(() => {
    env = {
      PUSH_DEVICES: createInMemoryKV(),
      APNS_KEY: 'test-key',
      APNS_KEY_ID: 'test-key-id',
      APNS_TEAM_ID: 'test-team-id',
    };
  });

  it.each([undefined, 'stale-workspace'])(
    'delivers Miki todo with workspace metadata %s',
    async workspaceId => {
      const send = jest.fn<SendAPNsNotification>(async () => ({ success: true }));
      const app = createTestApp(send, async (c: Context, next: Next) => {
        c.set('authenticatedUser', { id: 'user-1', email: 'user@example.com' });
        c.set('managedDeviceAuth', { ok: true, deviceId: '9ebc83c5d85d7b0e' });
        await next();
      });
      await env.PUSH_DEVICES.put('push-user-devices:user-1', JSON.stringify(['phone-1']));
      await env.PUSH_DEVICES.put(
        'push-device:user-1:phone-1',
        JSON.stringify({
          deviceId: 'phone-1',
          userEmail: 'user@example.com',
          pushToken: 'token-1',
          platform: 'ios',
          service: 'apns',
          status: 'active',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
      );
      const response = await app.request(
        '/me/push/send',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            payload: {
              type: 'todo_completed',
              title: 'Miki finished todo',
              body: 'Original validation completed',
              data: {
                agentId: 'aglit-miki-agent',
                sessionId: '66a00bd7-7862-40ea-8a06-e96dc4d2b46d',
                workspaceId,
              },
            },
          }),
        },
        env
      );
      expect(response.status).toBe(200);
      expect(send).toHaveBeenCalledTimes(1);
    }
  );

  it.each([undefined, 'forged-agent', 'aglit-agle-agent'])(
    'rejects ambiguous or foreign Miki agent %s before delivery',
    async agentId => {
      const send = jest.fn<SendAPNsNotification>(async () => ({ success: true }));
      const app = createTestApp(send, async (c: Context, next: Next) => {
        c.set('authenticatedUser', { id: 'user-1', email: 'user@example.com' });
        c.set('managedDeviceAuth', { ok: true, deviceId: '9ebc83c5d85d7b0e' });
        await next();
      });
      const response = await app.request(
        '/me/push/send',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            payload: { type: 'todo_completed', title: 'Todo', body: 'Done', data: { agentId } },
          }),
        },
        env
      );
      expect(response.status).toBe(403);
      expect(send).not.toHaveBeenCalled();
      expect(await env.PUSH_DEVICES.get('push-notification-audit-fallback:user-1')).toBeNull();
    }
  );

  it('defaults email notifications off and persists user-global updates', async () => {
    const app = createTestApp();
    const initial = await app.request('/me/push/preferences', {}, env);
    expect(initial.status).toBe(200);
    await expect(initial.json()).resolves.toMatchObject({
      success: true,
      preferences: {
        taskCreated: true,
        taskCompleted: true,
        taskUpdates: true,
        todoCompleted: true,
        todoCancelled: true,
        approvals: true,
        clarifications: true,
        chatReplies: true,
        emailNotifications: false,
      },
    });

    const updated = await app.request(
      '/me/push/preferences',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: { approvals: false } }),
      },
      env
    );
    expect(updated.status).toBe(200);
    await expect(updated.json()).resolves.toMatchObject({
      preferences: {
        approvals: false,
        taskCompleted: true,
        todoCompleted: true,
      },
    });
  });

  it('delivers repeated pushes without rewriting recent device heartbeats, but expires invalid tokens immediately', async () => {
    const sendAPNsNotification = jest.fn<SendAPNsNotification>(async () => ({
      success: true,
    }));
    const app = createTestApp(sendAPNsNotification);
    const deviceKey = 'push-device:user-1:device-1';
    await env.PUSH_DEVICES.put('push-user-devices:user-1', JSON.stringify(['device-1']));
    await env.PUSH_DEVICES.put(
      deviceKey,
      JSON.stringify({
        deviceId: 'device-1',
        userEmail: 'user@example.com',
        pushToken: 'token-1',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'iPhone',
        status: 'active',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        lastNotificationAt: new Date().toISOString(),
      })
    );
    const put = jest.spyOn(env.PUSH_DEVICES, 'put');
    const send = () =>
      app.request(
        '/me/push/send',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            payload: { type: 'task_created', title: 'Task', body: 'Created' },
          }),
        },
        env
      );
    expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(200);
    expect(sendAPNsNotification).toHaveBeenCalledTimes(2);
    expect(put.mock.calls.filter(([key]) => key === deviceKey)).toHaveLength(0);
    sendAPNsNotification.mockResolvedValueOnce({
      success: false,
      statusCode: 410,
      error: 'Unregistered',
    });
    expect((await send()).status).toBe(200);
    expect(await env.PUSH_DEVICES.get(deviceKey, 'json')).toMatchObject({
      status: 'expired',
    });
  });

  it('suppresses disabled approval notifications without expiring or retrying the device', async () => {
    const sendAPNsNotification = jest.fn<SendAPNsNotification>(async () => ({
      success: true,
    }));
    const app = createTestApp(sendAPNsNotification);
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
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'active',
      })
    );
    await app.request(
      '/me/push/preferences',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: { approvals: false } }),
      },
      env
    );

    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: {
            type: 'tool_approval_required',
            title: 'Agle needs approval',
            body: 'Deploy the app',
          },
        }),
      },
      env
    );

    await expect(response.json()).resolves.toMatchObject({
      success: true,
      sent: 0,
      results: [{ deviceId: 'device-1', success: true, suppressed: true }],
    });
    expect(sendAPNsNotification).not.toHaveBeenCalled();
  });

  it('persists encrypted media before delivering its notification', async () => {
    const assetId = '00000000-0000-4000-8000-000000000001';
    const token = 'random-capability-token-with-sufficient-length';
    const blob = {
      _aglitEncryptedBlob: true,
      senderPublicKey: 'sender-key',
      envelope: {
        _aglitEncrypted: true,
        algorithm: 'AES-256-GCM',
        nonce: 'nonce',
        ciphertext: 'encrypted-image',
      },
      mimeType: 'image/png',
      fileName: 'todo-preview.png',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    let storedAtDelivery: unknown;
    const app = createTestApp(async () => {
      storedAtDelivery = await env.PUSH_DEVICES.get(`push-encrypted-asset:${assetId}`, 'json');
      return { success: true, statusCode: 200 };
    });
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
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'active',
      })
    );
    const imageUrl = `https://console.aglit.ai/remote-access/api/notification-assets/${assetId}?token=${token}`;
    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          perDevicePayloads: [
            {
              deviceId: 'device-1',
              payload: {
                type: 'todo_completed',
                title: 'Done',
                body: 'Verified',
                imageUrl,
              },
            },
          ],
          encryptedAssets: [{ assetId, token, blob }],
        }),
      },
      env
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      sent: 1,
    });
    expect(storedAtDelivery).toEqual(
      expect.objectContaining({ tokenHash: expect.any(String), blob })
    );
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

  it('persists a token-free delivery audit record for the authenticated recipient', async () => {
    const app = createTestApp();
    await env.PUSH_DEVICES.put('push-user-devices:user-1', JSON.stringify(['device-1']));
    await env.PUSH_DEVICES.put(
      'push-device:user-1:device-1',
      JSON.stringify({
        deviceId: 'device-1',
        userEmail: 'user@example.com',
        pushToken: 'secret-device-token',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'iPhone',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'active',
      })
    );

    await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: {
            type: 'session_completed',
            title: 'Agle replied',
            body: 'The notification flow finished.',
          },
        }),
      },
      env
    );

    const response = await app.request('/me/push/notifications', {}, env);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      success: true,
      notifications: [
        {
          type: 'session_completed',
          title: 'Agle replied',
          outcome: 'delivered',
          deliveredCount: 1,
          attempts: [
            {
              deviceId: 'device-1',
              platform: 'ios',
              service: 'apns',
              success: true,
            },
          ],
        },
      ],
    });
    expect(JSON.stringify(body)).not.toContain('secret-device-token');
  });

  it('keeps an allowlisted chat target for its authorized recipient without push devices', async () => {
    const app = createTestApp();
    const sent = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: {
            type: 'task_created',
            title: 'Brian created task DEMO-10',
            body: 'Arkansas portal QA',
            data: {
              eventId: 'event-1',
              agentId: 'brian-agent',
              sessionId: 'brian-session',
              deviceId: 'brian-device',
              workspaceId: 'demo-workspace',
              taskId: 'task-10',
              actionCredential: 'must-not-leak',
            },
          },
        }),
      },
      env
    );
    expect(sent.status).toBe(200);

    const response = await app.request('/me/push/notifications', {}, env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      notifications: Array<{ attention?: Record<string, string> }>;
    };
    expect(body.notifications[0].attention).toEqual({
      eventId: 'event-1',
      agentId: 'brian-agent',
      sessionId: 'brian-session',
      deviceId: 'brian-device',
      workspaceId: 'demo-workspace',
      taskId: 'task-10',
    });
    expect(JSON.stringify(body.notifications[0])).not.toContain('must-not-leak');
  });

  it('denies unauthenticated notification audit reads before accessing records', async () => {
    const app = createTestApp(undefined, async c => c.json({ success: false }, 401));
    const listSpy = jest.spyOn(env.PUSH_DEVICES, 'list');
    const response = await app.request('/me/push/notifications', {}, env);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ success: false });
    expect(listSpy).not.toHaveBeenCalled();
  });

  it('passes each registered APNs environment to relay delivery', async () => {
    const sendAPNsNotification = jest.fn<SendAPNsNotification>(async () => ({
      success: true,
      statusCode: 200,
    }));
    const app = createTestApp(sendAPNsNotification);
    await env.PUSH_DEVICES.put(
      'push-user-devices:user-1',
      JSON.stringify(['device-development', 'device-production'])
    );
    for (const apnsEnvironment of ['development', 'production'] as const) {
      await env.PUSH_DEVICES.put(
        `push-device:user-1:device-${apnsEnvironment}`,
        JSON.stringify({
          deviceId: `device-${apnsEnvironment}`,
          userEmail: 'user@example.com',
          pushToken: `token-${apnsEnvironment}`,
          platform: 'ios',
          service: 'apns',
          deviceLabel: `iPhone ${apnsEnvironment}`,
          installationId: `installation-${apnsEnvironment}`,
          apnsEnvironment,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          status: 'active',
        })
      );
    }

    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: { title: 'Hello', body: 'World' } }),
      },
      env
    );

    expect(response.status).toBe(200);
    expect(sendAPNsNotification).toHaveBeenCalledTimes(2);
    expect(sendAPNsNotification.mock.calls.map(call => call[3])).toEqual([
      'development',
      'production',
    ]);
  });

  it('lists authorized recipient devices across the resolved allowlist', async () => {
    const app = createTestApp();
    await env.PUSH_DEVICES.put('push-user-devices:user-1', JSON.stringify(['device-self']));
    await env.PUSH_DEVICES.put('push-user-devices:user-2', JSON.stringify(['device-teammate']));
    await env.PUSH_DEVICES.put(
      'push-device:user-1:device-self',
      JSON.stringify({
        deviceId: 'device-self',
        userEmail: 'user@example.com',
        pushToken: 'token-self',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'Self iPhone',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'active',
      })
    );
    await env.PUSH_DEVICES.put(
      'push-device:user-2:device-teammate',
      JSON.stringify({
        deviceId: 'device-teammate',
        userEmail: 'teammate@example.com',
        pushToken: 'token-teammate',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'Teammate iPhone',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'active',
      })
    );

    const response = await app.request(
      '/me/push/devices?recipientEmail=teammate%40example.com',
      { method: 'GET' },
      env
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      success: true,
      devices: [
        expect.objectContaining({ deviceId: 'device-self' }),
        expect.objectContaining({ deviceId: 'device-teammate' }),
      ],
    });
  });

  it('rejects explicit sends when no authorized recipients resolve', async () => {
    const app = createPushNotificationManagementWorker({
      requireAuth: async (c: Context, next: Next) => {
        c.set('authenticatedUser', { id: 'user-1', email: 'user@example.com' });
        await next();
      },
      hashToken: async token => `hash-${token}`,
      generateDeviceId: () => 'generated-device',
      getExistingCreatedAt: async () => null,
      resolveAuthorizedNotificationRecipients: async () => [],
      resolveFcmServiceAccount: () => null,
      resolveWebPushPublicKey: () => null,
      buildAPNsPayload: payload => ({
        aps: { alert: { title: payload.title, body: payload.body } },
      }),
      sendAPNsNotification: jest.fn(async () => ({
        success: true,
        statusCode: 200,
      })),
      sendFcmNotification: jest.fn(async () => ({
        success: false,
        error: 'not configured',
      })),
      sendWebPushNotification: jest.fn(async () => ({
        success: false,
        error: 'not configured',
      })),
      pushDevicePrefix: 'push-device:',
      pushUserDevicesPrefix: 'push-user-devices:',
      pushTokenToDevicePrefix: 'push-token:',
      pushLatestNotificationPrefix: 'push-latest-notification:',
    });

    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          recipientEmails: ['outsider@example.com'],
          payload: { title: 'Hello', body: 'World' },
        }),
      },
      env
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      success: false,
      error: 'No authorized recipients resolved',
    });
  });

  it('sends once across stale records and APNs environment transitions', async () => {
    const sendAPNsNotification = jest.fn<SendAPNsNotification>(async () => ({
      success: true,
      statusCode: 200,
    }));
    const auditLog = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    const app = createTestApp(sendAPNsNotification);
    await env.PUSH_DEVICES.put(
      'push-user-devices:user-1',
      JSON.stringify(['device-duplicate', 'device-current'])
    );
    for (const deviceId of ['device-current', 'device-duplicate']) {
      await env.PUSH_DEVICES.put(
        `push-device:user-1:${deviceId}`,
        JSON.stringify({
          deviceId,
          userEmail: 'user@example.com',
          pushToken: `token-${deviceId}`,
          platform: 'ios',
          service: 'apns',
          deviceLabel: 'iPhone',
          installationId: deviceId === 'device-current' ? 'stable-installation-id' : null,
          encryptionPublicKey: 'shared-encryption-key',
          apnsEnvironment: deviceId === 'device-current' ? 'production' : 'development',
          createdAt: new Date().toISOString(),
          updatedAt:
            deviceId === 'device-current' ? '2026-07-09T12:00:00.000Z' : '2026-07-08T12:00:00.000Z',
          status: 'active',
        })
      );
    }

    const response = await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: { title: 'Hello', body: 'World' } }),
      },
      env
    );

    expect(sendAPNsNotification).toHaveBeenCalledTimes(1);
    expect(sendAPNsNotification.mock.calls[0]?.[1]).toBe('token-device-current');
    expect(sendAPNsNotification.mock.calls[0]?.[3]).toBe('production');
    const auditEntries = auditLog.mock.calls
      .filter(call => call[0] === '🔔 [Push Delivery Audit]')
      .map(call => JSON.parse(String(call[1])));
    expect(auditEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          deviceId: 'device-current',
          decision: 'selected',
          reason: 'selected_latest_registration',
          apnsEnvironment: 'production',
        }),
        expect.objectContaining({
          deviceId: 'device-duplicate',
          decision: 'suppressed',
          reason: 'duplicate_installation',
          selectedDeviceId: 'device-current',
        }),
      ])
    );
    expect(JSON.stringify(auditEntries)).not.toContain('token-device');
    expect(JSON.stringify(auditEntries)).not.toContain('shared-encryption-key');
    auditLog.mockRestore();
    await expect(response.json()).resolves.toMatchObject({
      sent: 1,
      results: [
        {
          deviceId: 'device-duplicate',
          success: true,
          suppressed: true,
          selected: false,
          reason: 'duplicate_installation',
          selectedDeviceId: 'device-current',
        },
        { deviceId: 'device-current', success: true },
      ],
    });
  });

  it('atomically replaces the record and token index for the same installation', async () => {
    const app = createTestApp();
    await env.PUSH_DEVICES.put(
      'push-user-devices:user-1',
      JSON.stringify(['device-old', 'device-old', 'device-missing'])
    );
    await env.PUSH_DEVICES.put(
      'push-device:user-1:device-old',
      JSON.stringify({
        deviceId: 'device-old',
        userEmail: 'user@example.com',
        pushToken: 'token-old',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'iPhone',
        installationId: 'stable-installation-id',
        apnsEnvironment: 'development',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'active',
      })
    );
    await env.PUSH_DEVICES.put('push-token:hash-token-old', 'user-1:device-old');

    const response = await app.request(
      '/me/push/devices',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pushToken: 'token-new',
          platform: 'ios',
          service: 'apns',
          deviceLabel: 'iPhone',
          installationId: 'stable-installation-id',
          apnsEnvironment: 'development',
        }),
      },
      env
    );

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { deviceId: string };
    expect(await env.PUSH_DEVICES.get('push-device:user-1:device-old')).toBeNull();
    expect(await env.PUSH_DEVICES.get('push-token:hash-token-old')).toBeNull();
    expect(await env.PUSH_DEVICES.get('push-token:hash-token-new')).toBe(
      `user-1:${payload.deviceId}`
    );
    expect(await env.PUSH_DEVICES.get('push-user-devices:user-1', 'json')).toEqual([
      payload.deviceId,
    ]);
    await expect(
      env.PUSH_DEVICES.get(`push-device:user-1:${payload.deviceId}`, 'json')
    ).resolves.toMatchObject({
      deviceId: payload.deviceId,
      pushToken: 'token-new',
      platform: 'ios',
      installationId: 'stable-installation-id',
      status: 'active',
    });
  });

  it('reuses one device record across token refreshes and retains other installations', async () => {
    const app = createTestApp();
    const register = async (pushToken: string, installationId: string) => {
      const response = await app.request(
        '/me/push/devices',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pushToken,
            platform: 'ios',
            service: 'apns',
            deviceLabel: 'iPhone',
            installationId,
            apnsEnvironment: 'production',
          }),
        },
        env
      );
      expect(response.status).toBe(200);
      return (await response.json()) as { deviceId: string };
    };

    const first = await register('token-first', 'installation-one');
    const secondInstallation = await register('token-other', 'installation-two');
    const refreshed = await register('token-refreshed', 'installation-one');

    expect(refreshed.deviceId).toBe(first.deviceId);
    expect(secondInstallation.deviceId).not.toBe(first.deviceId);
    expect(await env.PUSH_DEVICES.get('push-token:hash-token-first')).toBeNull();
    expect(await env.PUSH_DEVICES.get('push-token:hash-token-refreshed')).toBe(
      `user-1:${first.deviceId}`
    );
    expect(await env.PUSH_DEVICES.get('push-user-devices:user-1', 'json')).toEqual([
      secondInstallation.deviceId,
      first.deviceId,
    ]);
    await expect(
      env.PUSH_DEVICES.get(`push-device:user-1:${secondInstallation.deviceId}`, 'json')
    ).resolves.toMatchObject({
      pushToken: 'token-other',
      installationId: 'installation-two',
      status: 'active',
    });
  });

  it.each([
    { statusCode: 400, error: 'BadDeviceToken' },
    { statusCode: 410, error: 'Unregistered' },
  ])('expires APNs records after $error', async relayResult => {
    const sendAPNsNotification = jest.fn<SendAPNsNotification>(async () => ({
      success: false,
      ...relayResult,
    }));
    const app = createTestApp(sendAPNsNotification);
    await env.PUSH_DEVICES.put('push-user-devices:user-1', JSON.stringify(['device-invalid']));
    await env.PUSH_DEVICES.put(
      'push-device:user-1:device-invalid',
      JSON.stringify({
        deviceId: 'device-invalid',
        userEmail: 'user@example.com',
        pushToken: 'token-invalid',
        platform: 'ios',
        service: 'apns',
        deviceLabel: 'iPhone',
        installationId: 'installation-invalid',
        apnsEnvironment: 'development',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        status: 'active',
      })
    );

    await app.request(
      '/me/push/send',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ payload: { title: 'Hello', body: 'World' } }),
      },
      env
    );

    const updated = await env.PUSH_DEVICES.get('push-device:user-1:device-invalid', 'json');
    expect(updated.status).toBe('expired');
  });
});

describe('authenticated notification stream', () => {
  it('denies unauthenticated callers before accessing the event binding', async () => {
    const get = jest.fn();
    const app = createTestApp(undefined, async c => c.json({ error: 'Unauthorized' }, 401));
    const response = await app.request(
      '/me/push/notifications/stream',
      {},
      {
        USER_NOTIFICATION_EVENTS: { get },
      }
    );
    expect(response.status).toBe(401);
    expect(get).not.toHaveBeenCalled();
  });

  it('selects only the verified user and forwards the reconnect cursor without KV access', async () => {
    const fetch = jest.fn(
      async (_url: string, _options: unknown) =>
        new Response(': connected\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        })
    );
    const idFromName = jest.fn((id: string) => id);
    const get = jest.fn(() => ({ fetch }));
    const response = await createTestApp().request(
      '/me/push/notifications/stream?after=audit-1',
      {},
      {
        USER_NOTIFICATION_EVENTS: { idFromName, get },
      }
    );
    expect(response.status).toBe(200);
    expect(idFromName).toHaveBeenCalledWith('user-1');
    expect(fetch.mock.calls[0][0]).toBe(
      'https://notification-events.internal/events?after=audit-1'
    );
    await response.text();
  });

  it('rejects claimed users and reports unavailable binding without polling fallback', async () => {
    const get = jest.fn();
    const app = createTestApp();
    const invalid = await app.request(
      '/me/push/notifications/stream?userId=user-2',
      {},
      {
        USER_NOTIFICATION_EVENTS: { get },
      }
    );
    expect(invalid.status).toBe(400);
    expect(get).not.toHaveBeenCalled();
    expect((await app.request('/me/push/notifications/stream', {}, {})).status).toBe(503);
  });
});

test('publishes the persisted allowlisted event to the authorized recipient even without OS push devices', async () => {
  const publish = jest.fn(
    async (_url: string, _options: { body: string }) => new Response(null, { status: 204 })
  );
  const idFromName = jest.fn((id: string) => id);
  const env = {
    PUSH_DEVICES: createInMemoryKV(),
    USER_NOTIFICATION_EVENTS: {
      idFromName,
      get: () => ({ fetch: publish }),
    },
  };
  const response = await createTestApp().request(
    '/me/push/send',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payload: {
          type: 'task_created',
          title: 'Task',
          body: 'Work',
          data: {
            agentId: 'agent',
            sessionId: 'session',
            deviceId: 'device',
            workspaceId: 'workspace',
            actionCredential: 'must-not-leak',
          },
        },
      }),
    },
    env
  );
  expect(response.status).toBe(200);
  expect(idFromName).toHaveBeenCalledWith('user-1');
  expect(publish).toHaveBeenCalledTimes(1);
  const event = JSON.parse(publish.mock.calls[0][1].body);
  expect((await env.PUSH_DEVICES.list({ prefix: 'push-notification-audit:' })).keys).toHaveLength(
    0
  );
  expect(event.attention).toMatchObject({ deviceId: 'device' });
  expect(JSON.stringify(event)).not.toContain('must-not-leak');
});

test('stores non-attention audit in the same user object without a separate KV copy', async () => {
  let record: unknown;
  const get = jest.fn(() => ({
    fetch: async (_url: string, init?: { body?: string }) => {
      if (init?.body) {
        record = JSON.parse(init.body);
        return new Response(null, { status: 204 });
      }
      return Response.json({ notifications: [record] });
    },
  }));
  const idFromName = jest.fn((id: string) => id);
  const env = {
    PUSH_DEVICES: createInMemoryKV(),
    USER_NOTIFICATION_EVENTS: { idFromName, get },
  };
  const response = await createTestApp().request(
    '/me/push/send',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        payload: { type: 'task_created', title: 'Task', body: 'Work' },
      }),
    },
    env
  );
  expect(response.status).toBe(200);
  expect(get).toHaveBeenCalledTimes(1);
  expect((await env.PUSH_DEVICES.list({ prefix: 'push-notification-audit:' })).keys).toHaveLength(
    0
  );
  const audit = await createTestApp().request('/me/push/notifications', {}, env);
  const auditBody = (await audit.json()) as { notifications: unknown[] };
  expect(auditBody.notifications).toHaveLength(1);
});
