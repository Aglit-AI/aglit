import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import type {
  DeviceRegistrationRequest,
  PushNotificationPayload,
  RegisteredPushDevice,
} from '@aglit-ai/types';
import type { KVNamespace } from '@cloudflare/workers-types';

export type PushNotificationManagementWorkerDependencies = {
  requireAuth: MiddlewareHandler;
  hashToken: (token: string) => Promise<string>;
  generateDeviceId: () => string;
  getExistingCreatedAt: (c: Context, userId: string, deviceId: string) => Promise<string | null>;
  resolveFcmServiceAccount: (env: unknown) => unknown | null;
  resolveWebPushPublicKey: (env: unknown) => string | null;
  buildAPNsPayload: (payload: PushNotificationPayload) => Record<string, unknown>;
  sendAPNsNotification: (
    env: unknown,
    deviceToken: string,
    apnsPayload: Record<string, unknown>
  ) => Promise<{ success: boolean; apnsId?: string; error?: string; statusCode?: number }>;
  sendFcmNotification: (
    env: unknown,
    deviceToken: string,
    payload: PushNotificationPayload
  ) => Promise<{ success: boolean; error?: string; statusCode?: number }>;
  sendWebPushNotification: (
    env: unknown,
    endpoint: string,
    payload?: PushNotificationPayload,
    webPushKeys?: { p256dh: string; auth: string } | null
  ) => Promise<{ success: boolean; error?: string; statusCode?: number }>;
  pushDevicePrefix: string;
  pushUserDevicesPrefix: string;
  pushTokenToDevicePrefix: string;
  pushLatestNotificationPrefix: string;
};

type AuthenticatedUserLike = {
  id?: string;
  email?: string;
};

const getAuthenticatedUser = (c: Context): AuthenticatedUserLike | undefined =>
  c.get('authenticatedUser') as AuthenticatedUserLike | undefined;

const buildLatestNotificationRecord = (payload: PushNotificationPayload) => ({
  type: payload.type,
  title: payload.title,
  body: payload.body,
  imageUrl: payload.imageUrl ?? null,
  data: payload.data ?? {},
  createdAt: new Date().toISOString(),
});

export const createPushNotificationManagementWorker = (
  deps: PushNotificationManagementWorkerDependencies
) => {
  const app = new Hono();

  app.post('/me/push/diagnostic', async c => {
    try {
      const diagnostic = await c.req.json();
      console.info('🔔 [Push Diagnostic]', JSON.stringify(diagnostic));
      return c.json({ success: true, received: true });
    } catch (error) {
      console.error('❌ [Push Diagnostic] Error:', error);
      return c.json({ success: false, error: 'Failed to process diagnostic' }, 500);
    }
  });

  app.get('/me/push/webpush-config', deps.requireAuth, c => {
    const publicKey = deps.resolveWebPushPublicKey(c.env);
    return c.json({
      success: true,
      supported: Boolean(publicKey),
      publicKey,
    });
  });

  app.post('/me/push/devices', deps.requireAuth, async c => {
    try {
      const authenticatedUser = getAuthenticatedUser(c);
      const userId = authenticatedUser?.id;
      const userEmail = authenticatedUser?.email;

      if (!userId || !userEmail) {
        return c.json({ success: false, error: 'Missing authentication data' }, 403);
      }

      const body = (await c.req.json()) as DeviceRegistrationRequest;
      if (!body.pushToken) {
        return c.json({ success: false, error: 'pushToken is required' }, 400);
      }
      if (!body.platform) {
        return c.json({ success: false, error: 'platform is required' }, 400);
      }
      if (!body.deviceLabel) {
        return c.json({ success: false, error: 'deviceLabel is required' }, 400);
      }

      const tokenHash = await deps.hashToken(body.pushToken);
      const tokenKey = `${deps.pushTokenToDevicePrefix}${tokenHash}`;
      const existingMapping = await (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES.get(
        tokenKey
      );

      let deviceId: string;
      let isUpdate = false;
      let existingDevice: RegisteredPushDevice | null = null;

      if (existingMapping) {
        const [existingUserId, existingDeviceId] = existingMapping.split(':');
        if (existingUserId !== userId) {
          deviceId = deps.generateDeviceId();
        } else {
          deviceId = existingDeviceId;
          isUpdate = true;
        }
      } else {
        deviceId = deps.generateDeviceId();
      }

      const now = new Date().toISOString();
      const service =
        body.service ??
        (body.platform === 'ios' ? 'apns' : body.platform === 'web' ? 'webpush' : 'fcm');
      if (isUpdate) {
        const deviceKey = `${deps.pushDevicePrefix}${userId}:${deviceId}`;
        const deviceData = await (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES.get(
          deviceKey
        );
        if (deviceData) {
          try {
            existingDevice = JSON.parse(deviceData) as RegisteredPushDevice;
          } catch (error) {
            console.warn('⚠️ [Push] Failed to parse existing device record:', error);
          }
        }
      }

      const device: RegisteredPushDevice = {
        deviceId,
        userEmail,
        pushToken: body.pushToken,
        platform: body.platform,
        service,
        deviceLabel: body.deviceLabel,
        deviceFingerprint: body.deviceFingerprint ?? null,
        encryptionPublicKey:
          typeof body.encryptionPublicKey === 'string'
            ? body.encryptionPublicKey
            : (existingDevice?.encryptionPublicKey ?? null),
        webPushKeys: body.webPushKeys ?? existingDevice?.webPushKeys ?? null,
        appVersion: body.appVersion ?? null,
        osVersion: body.osVersion ?? null,
        createdAt: isUpdate ? ((await deps.getExistingCreatedAt(c, userId, deviceId)) ?? now) : now,
        updatedAt: now,
        lastNotificationAt: null,
        status: 'active',
      };

      const pushDevices = (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES;
      const deviceKey = `${deps.pushDevicePrefix}${userId}:${deviceId}`;
      await pushDevices.put(deviceKey, JSON.stringify(device));
      await pushDevices.put(tokenKey, `${userId}:${deviceId}`);

      const userDevicesKey = `${deps.pushUserDevicesPrefix}${userId}`;
      const existingDevices = await pushDevices.get(userDevicesKey);
      const deviceIds: string[] = existingDevices ? JSON.parse(existingDevices) : [];
      if (!deviceIds.includes(deviceId)) {
        deviceIds.push(deviceId);
        await pushDevices.put(userDevicesKey, JSON.stringify(deviceIds));
      }

      return c.json({ success: true, deviceId });
    } catch (error) {
      console.error('❌ [Push] Device registration error:', error);
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to register device',
        },
        500
      );
    }
  });

  app.delete('/me/push/devices/:deviceId', deps.requireAuth, async c => {
    try {
      const authenticatedUser = getAuthenticatedUser(c);
      const userId = authenticatedUser?.id;
      const deviceId = c.req.param('deviceId');

      if (!userId) {
        return c.json({ success: false, error: 'Missing authentication data' }, 403);
      }

      const pushDevices = (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES;
      const deviceKey = `${deps.pushDevicePrefix}${userId}:${deviceId}`;
      const existingDevice = await pushDevices.get(deviceKey);

      if (!existingDevice) {
        return c.json({ success: false, error: 'Device not found' }, 404);
      }

      const device = JSON.parse(existingDevice) as RegisteredPushDevice;
      await pushDevices.delete(deviceKey);

      const tokenHash = await deps.hashToken(device.pushToken);
      await pushDevices.delete(`${deps.pushTokenToDevicePrefix}${tokenHash}`);

      const userDevicesKey = `${deps.pushUserDevicesPrefix}${userId}`;
      const existingDevices = await pushDevices.get(userDevicesKey);
      if (existingDevices) {
        const deviceIds: string[] = JSON.parse(existingDevices);
        const updatedIds = deviceIds.filter(id => id !== deviceId);
        await pushDevices.put(userDevicesKey, JSON.stringify(updatedIds));
      }

      return c.json({ success: true });
    } catch (error) {
      console.error('❌ [Push] Device unregistration error:', error);
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to unregister device',
        },
        500
      );
    }
  });

  app.get('/me/push/devices', deps.requireAuth, async c => {
    try {
      const authenticatedUser = getAuthenticatedUser(c);
      const userId = authenticatedUser?.id;

      if (!userId) {
        return c.json({ success: false, error: 'Missing authentication data' }, 403);
      }

      const pushDevices = (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES;
      const userDevicesKey = `${deps.pushUserDevicesPrefix}${userId}`;
      const existingDevices = await pushDevices.get(userDevicesKey);

      if (!existingDevices) {
        return c.json({ success: true, devices: [] });
      }

      const deviceIds: string[] = JSON.parse(existingDevices);
      const devices: RegisteredPushDevice[] = [];

      for (const deviceId of deviceIds) {
        const deviceKey = `${deps.pushDevicePrefix}${userId}:${deviceId}`;
        const deviceData = await pushDevices.get(deviceKey);
        if (!deviceData) {
          continue;
        }
        const device = JSON.parse(deviceData) as RegisteredPushDevice;
        if (device.status === 'active') {
          devices.push(device);
        }
      }

      return c.json({ success: true, devices });
    } catch (error) {
      console.error('❌ [Push] List devices error:', error);
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to list devices',
        },
        500
      );
    }
  });

  app.get('/me/push/notifications/latest', deps.requireAuth, async c => {
    try {
      const authenticatedUser = getAuthenticatedUser(c);
      const userId = authenticatedUser?.id;

      if (!userId) {
        return c.json({ success: false, error: 'Missing authentication data' }, 403);
      }

      const latestKey = `${deps.pushLatestNotificationPrefix}${userId}`;
      const latest = await (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES.get(latestKey);
      return c.json({
        success: true,
        notification: latest ? JSON.parse(latest) : null,
      });
    } catch (error) {
      console.error('❌ [Push] Latest notification read error:', error);
      return c.json({ success: false, error: 'Failed to read latest notification' }, 500);
    }
  });

  app.post('/me/push/send', deps.requireAuth, async c => {
    try {
      const authenticatedUser = getAuthenticatedUser(c);
      const userId = authenticatedUser?.id;

      if (!userId) {
        return c.json({ success: false, error: 'Missing authentication data' }, 403);
      }

      const env = c.env as {
        PUSH_DEVICES: KVNamespace;
        APNS_KEY?: string;
        APNS_KEY_ID?: string;
        APNS_TEAM_ID?: string;
      };
      const hasApnsConfig = !!(env.APNS_KEY && env.APNS_KEY_ID && env.APNS_TEAM_ID);
      const hasFcmConfig = deps.resolveFcmServiceAccount(c.env) !== null;
      const hasWebPushConfig = deps.resolveWebPushPublicKey(c.env) !== null;

      const body = await c.req.json<{
        payload?: PushNotificationPayload;
        perDevicePayloads?: Array<{ deviceId: string; payload: PushNotificationPayload }>;
      }>();

      if (!body.payload && (!body.perDevicePayloads || body.perDevicePayloads.length === 0)) {
        return c.json({ success: false, error: 'payload or perDevicePayloads is required' }, 400);
      }

      const userDevicesKey = `${deps.pushUserDevicesPrefix}${userId}`;
      const existingDevices = await env.PUSH_DEVICES.get(userDevicesKey);
      if (!existingDevices) {
        return c.json({ success: true, sent: 0, results: [] });
      }

      const deviceIds: string[] = JSON.parse(existingDevices);
      const results: Array<{ deviceId: string; success: boolean; error?: string }> = [];
      let successCount = 0;
      const perDevicePayloadMap = new Map<string, PushNotificationPayload>();
      if (body.perDevicePayloads) {
        for (const entry of body.perDevicePayloads) {
          if (entry && typeof entry.deviceId === 'string' && entry.payload) {
            perDevicePayloadMap.set(entry.deviceId, entry.payload);
          }
        }
      }

      const persistLatestNotification = async (payload: PushNotificationPayload) => {
        const latestKey = `${deps.pushLatestNotificationPrefix}${userId}`;
        await env.PUSH_DEVICES.put(latestKey, JSON.stringify(buildLatestNotificationRecord(payload)), {
          expirationTtl: 60 * 60 * 24 * 7,
        });
      };

      for (const deviceId of deviceIds) {
        const deviceKey = `${deps.pushDevicePrefix}${userId}:${deviceId}`;
        const deviceData = await env.PUSH_DEVICES.get(deviceKey);
        if (!deviceData) {
          continue;
        }
        const device = JSON.parse(deviceData) as RegisteredPushDevice;
        if (device.status !== 'active') {
          continue;
        }

        const payloadForDevice = perDevicePayloadMap.get(deviceId) ?? body.payload;
        if (!payloadForDevice) {
          continue;
        }

        if (device.platform === 'ios' && device.service === 'apns') {
          if (!hasApnsConfig) {
            results.push({ deviceId, success: false, error: 'APNs not configured on server' });
            continue;
          }

          const cleanToken = device.pushToken.replace(/[<>\s]/g, '');
          const apnsPayload = deps.buildAPNsPayload(payloadForDevice);
          const result = await deps.sendAPNsNotification(c.env, cleanToken, apnsPayload);

          if (result.success) {
            successCount += 1;
            results.push({ deviceId, success: true });
            await persistLatestNotification(payloadForDevice);
            device.lastNotificationAt = new Date().toISOString();
            await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
          } else {
            results.push({ deviceId, success: false, error: result.error });
            if (result.statusCode === 410) {
              device.status = 'expired';
              await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
            }
          }
          continue;
        }

        if (device.platform === 'android' && device.service === 'fcm') {
          if (!hasFcmConfig) {
            results.push({ deviceId, success: false, error: 'FCM not configured on server' });
            continue;
          }

          const result = await deps.sendFcmNotification(c.env, device.pushToken, payloadForDevice);
          if (result.success) {
            successCount += 1;
            results.push({ deviceId, success: true });
            await persistLatestNotification(payloadForDevice);
            device.lastNotificationAt = new Date().toISOString();
            await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
          } else {
            results.push({ deviceId, success: false, error: result.error });
            if (result.statusCode === 404) {
              device.status = 'expired';
              await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
            }
          }
          continue;
        }

        if (device.platform === 'web' && device.service === 'webpush') {
          if (!hasWebPushConfig) {
            results.push({ deviceId, success: false, error: 'Web Push not configured on server' });
            continue;
          }

          await persistLatestNotification(payloadForDevice);

          const result = await deps.sendWebPushNotification(
            c.env,
            device.pushToken,
            payloadForDevice,
            device.webPushKeys ?? null
          );
          if (result.success) {
            successCount += 1;
            results.push({ deviceId, success: true });
            device.lastNotificationAt = new Date().toISOString();
            await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
          } else {
            results.push({ deviceId, success: false, error: result.error });
            if (result.statusCode === 404 || result.statusCode === 410) {
              device.status = 'expired';
              await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
            }
          }
        }
      }

      return c.json({ success: true, sent: successCount, results });
    } catch (error) {
      console.error('❌ [Push] Send notification error:', error);
      return c.json(
        {
          success: false,
          error: error instanceof Error ? error.message : 'Failed to send notification',
        },
        500
      );
    }
  });

  return app;
};
