import type {
  APNsEnvironment,
  DeviceRegistrationRequest,
  PushNotificationAuditAttempt,
  PushNotificationAuditAttention,
  PushNotificationAuditOutcome,
  PushNotificationAuditRecord,
  PushNotificationPayload,
  RegisteredPushDevice,
} from '@aglit-ai/types';
import type { KVNamespace } from '@cloudflare/workers-types';
import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import type { EnrolledTeamEnv } from './enrolled-team';

import {
  NOTIFICATION_AUDIT_FALLBACK_PREFIX,
  type NotificationEventEnv,
  notificationEventStub,
  notificationEventStream,
} from './notification-event-state';
import {
  disabledNotificationPreference,
  resolveVerifiedNotificationSource,
} from './notification-preference-policy';

type PushNotificationManagementBindings = EnrolledTeamEnv & NotificationEventEnv & {
  PUSH_DEVICES: KVNamespace;
  APNS_KEY?: string;
  APNS_KEY_ID?: string;
  APNS_TEAM_ID?: string;
};

export type PushNotificationManagementWorkerDependencies = {
  requireAuth: MiddlewareHandler;
  hashToken: (token: string) => Promise<string>;
  generateDeviceId: () => string;
  getExistingCreatedAt: (c: Context, userId: string, deviceId: string) => Promise<string | null>;
  resolveAuthorizedNotificationRecipients: (
    env: unknown,
    authenticatedUser: AuthenticatedUserLike,
    recipientEmails?: string[] | null,
    source?: { deviceId: string; agentId?: string }
  ) => Promise<Array<{ userId: string; email: string }>>;
  resolveFcmServiceAccount: (env: unknown) => unknown | null;
  resolveWebPushPublicKey: (env: unknown) => string | null;
  buildAPNsPayload: (payload: PushNotificationPayload) => Record<string, unknown>;
  sendAPNsNotification: (
    env: unknown,
    deviceToken: string,
    apnsPayload: Record<string, unknown>,
    apnsEnvironment?: APNsEnvironment | null
  ) => Promise<{
    success: boolean;
    apnsId?: string;
    error?: string;
    statusCode?: number;
  }>;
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

type PushDeviceEntry = {
  userId: string;
  device: RegisteredPushDevice;
};

const NOTIFICATION_RECIPIENT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;
const PUSH_NOTIFICATION_PREFERENCES_PREFIX = 'push-preferences:';
const PUSH_NOTIFICATION_AUDIT_PREFIX = 'push-notification-audit:';
const PUSH_NOTIFICATION_AUDIT_LIMIT = 100;
const PUSH_DELIVERY_HEARTBEAT_MS = 5 * 60_000;
export const PUSH_ENCRYPTED_ASSET_PREFIX = 'push-encrypted-asset:';
const PUSH_ENCRYPTED_ASSET_TTL_SECONDS = 24 * 60 * 60;
const PUSH_ENCRYPTED_ASSET_MAX_JSON_BYTES = 4 * 1024 * 1024;
export const hashPushEncryptedAssetToken = async (token: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
};

type PushNotificationPreferences = {
  notificationsFromICs: boolean;
  notificationsFromManagers: boolean;
  crossAgentCommunication: boolean;
  taskCreated: boolean;
  taskCompleted: boolean;
  taskUpdates: boolean;
  todoCompleted: boolean;
  todoCancelled: boolean;
  approvals: boolean;
  clarifications: boolean;
  chatReplies: boolean;
  emailNotifications: boolean;
};

const DEFAULT_PUSH_NOTIFICATION_PREFERENCES: PushNotificationPreferences = {
  notificationsFromICs: true,
  notificationsFromManagers: true,
  crossAgentCommunication: true,
  taskCreated: true,
  taskCompleted: true,
  taskUpdates: true,
  todoCompleted: true,
  todoCancelled: true,
  approvals: true,
  clarifications: true,
  chatReplies: true,
  emailNotifications: false,
};

const normalizePushNotificationPreferences = (value: unknown): PushNotificationPreferences => {
  const record =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return Object.fromEntries(
    Object.entries(DEFAULT_PUSH_NOTIFICATION_PREFERENCES).map(([key, defaultValue]) => [
      key,
      typeof record[key] === 'boolean' ? record[key] : defaultValue,
    ])
  ) as PushNotificationPreferences;
};

const resolvePushPreferenceCategory = (
  payload: PushNotificationPayload
): keyof PushNotificationPreferences => {
  const explicit = payload.data?.preferenceCategory;
  if (explicit && explicit in DEFAULT_PUSH_NOTIFICATION_PREFERENCES) {
    return explicit as keyof PushNotificationPreferences;
  }
  switch (payload.type) {
    case 'tool_approval_required':
      return 'approvals';
    case 'task_clarification_required':
      return 'clarifications';
    case 'todo_completed':
      return 'todoCompleted';
    case 'todo_cancelled':
      return 'todoCancelled';
    case 'task_created':
      return 'taskCreated';
    case 'task_updated':
      return 'taskUpdates';
    default:
      return 'chatReplies';
  }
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

const readNonEmptyString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const projectNotificationAttention = (
  payload: PushNotificationPayload
): PushNotificationAuditAttention | undefined => {
  const data = payload.data ?? {};
  const agentId = readNonEmptyString(data.agentId);
  const sessionId = readNonEmptyString(data.sessionId);
  const deviceId = readNonEmptyString(data.deviceId);
  if (!agentId || !sessionId || !deviceId) return undefined;
  if (
    payload.type !== 'task_created' &&
    payload.type !== 'task_updated' &&
    payload.type !== 'session_completed' &&
    payload.type !== 'task_clarification_required' &&
    payload.type !== 'tool_approval_required'
  )
    return undefined;
  const attention: PushNotificationAuditAttention = {
    agentId,
    sessionId,
    deviceId,
  };
  for (const key of [
    'eventId',
    'taskId',
    'taskName',
    'ticketId',
    'agentName',
    'attentionKind',
  ] as const) {
    const value = readNonEmptyString(data[key]);
    if (value) attention[key] = value;
  }
  return attention;
};

const resolvePushNotificationAuditOutcome = (
  attempts: PushNotificationAuditAttempt[]
): PushNotificationAuditOutcome => {
  if (attempts.length === 0) return 'no_devices';
  const deliveredCount = attempts.filter(attempt => attempt.success && !attempt.suppressed).length;
  const failedCount = attempts.filter(attempt => !attempt.success).length;
  if (deliveredCount > 0 && failedCount > 0) return 'partially_delivered';
  if (deliveredCount > 0) return 'delivered';
  if (attempts.every(attempt => attempt.suppressed)) return 'suppressed';
  return 'failed';
};

const persistPushNotificationAuditRecord = async (
  pushDevices: KVNamespace,
  recipientUserId: string,
  payload: PushNotificationPayload,
  attempts: PushNotificationAuditAttempt[],
  env: NotificationEventEnv
) => {
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const attention = projectNotificationAttention(payload);
  const record: PushNotificationAuditRecord = {
    id,
    type: payload.type,
    title: payload.title,
    body: payload.body,
    imageUrl: payload.imageUrl ?? null,
    createdAt,
    outcome: resolvePushNotificationAuditOutcome(attempts),
    deliveredCount: attempts.filter(attempt => attempt.success && !attempt.suppressed).length,
    attempts,
    ...(attention ? { attention } : {}),
  };
  const prefix = `${PUSH_NOTIFICATION_AUDIT_PREFIX}${recipientUserId}:`;
  const reverseTimestamp = String(Number.MAX_SAFE_INTEGER - Date.parse(createdAt)).padStart(
    16,
    '0'
  );
  const stream = notificationEventStub(env, recipientUserId);
  if (stream) {
    // A stream outage must not cause the sender to repeat already-delivered OS pushes.
    try {
      const response = await stream.fetch('https://notification-events.internal/events', {
        method: 'POST',
        body: JSON.stringify(record),
        signal: AbortSignal.timeout(
          5_000
        ) as unknown as import('@cloudflare/workers-types').AbortSignal,
      });
      if (!response.ok) throw new Error(`Notification stream publish failed (${response.status})`);
      return;
    } catch (error) {
      console.warn('[Push] Notification stream publish failed', error);
    }
  }

  // Compatibility/outage path only. Mark new fallback records so a recovered
  // object imports them on the next authenticated history read.
  await pushDevices.put(`${prefix}${reverseTimestamp}:${id}`, JSON.stringify(record), {
    expirationTtl: 30 * 24 * 60 * 60,
  });
  if (stream) {
    await pushDevices.put(`${NOTIFICATION_AUDIT_FALLBACK_PREFIX}${recipientUserId}`, id, {
      expirationTtl: 30 * 24 * 60 * 60,
    });
  }

  const listed = await pushDevices.list({
    prefix,
    limit: PUSH_NOTIFICATION_AUDIT_LIMIT + 25,
  });
  const expiredKeys = listed.keys.slice(PUSH_NOTIFICATION_AUDIT_LIMIT);
  if (expiredKeys.length > 0) {
    await Promise.all(expiredKeys.map(entry => pushDevices.delete(entry.name)));
  }
};

const isAPNsEnvironment = (value: unknown): value is APNsEnvironment =>
  value === 'development' || value === 'production';

const getInstallationDeviceId = async (
  deps: PushNotificationManagementWorkerDependencies,
  userId: string,
  platform: DeviceRegistrationRequest['platform'],
  installationId: string
): Promise<string> =>
  `installation-${encodeURIComponent(
    await deps.hashToken(`${userId}:${platform}:${installationId}`)
  )}`;

const deleteTokenIndexIfOwnedByDevice = async (
  pushDevices: KVNamespace,
  deps: PushNotificationManagementWorkerDependencies,
  userId: string,
  device: RegisteredPushDevice
): Promise<void> => {
  const tokenHash = await deps.hashToken(device.pushToken);
  const tokenKey = `${deps.pushTokenToDevicePrefix}${tokenHash}`;
  const mapping = await pushDevices.get(tokenKey);
  if (mapping === `${userId}:${device.deviceId}`) {
    await pushDevices.delete(tokenKey);
  }
};

type PushInstallationIdentitySource =
  | 'installation_id'
  | 'device_fingerprint'
  | 'encryption_key'
  | 'push_token';

type APNsDeliveryDecision = {
  selected: boolean;
  reason: 'selected_only_registration' | 'selected_latest_registration' | 'duplicate_installation';
  selectedDeviceId: string;
  identitySources: PushInstallationIdentitySource[];
};

const getPushInstallationIdentityKeys = (
  device: RegisteredPushDevice
): Array<{ key: string; source: PushInstallationIdentitySource }> => {
  const prefix = `${device.platform}:${device.service}`;
  const keys: Array<{ key: string; source: PushInstallationIdentitySource }> = [];
  if (device.installationId) {
    keys.push({
      key: `${prefix}:installation:${device.installationId}`,
      source: 'installation_id',
    });
  }
  if (device.deviceFingerprint) {
    keys.push({
      key: `${prefix}:fingerprint:${device.deviceFingerprint}`,
      source: 'device_fingerprint',
    });
  }
  if (device.encryptionPublicKey) {
    keys.push({
      key: `${prefix}:encryption:${device.encryptionPublicKey}`,
      source: 'encryption_key',
    });
  }
  // The token is used only as an in-memory identity key. It is never included in audit output.
  keys.push({
    key: `${prefix}:token:${device.pushToken.replace(/[<>\s]/g, '')}`,
    source: 'push_token',
  });
  return keys;
};

const resolveAPNsDeliveryDecisions = (
  deviceEntries: PushDeviceEntry[]
): Map<string, APNsDeliveryDecision> => {
  const entries = deviceEntries.filter(
    ({ device }) =>
      device.status === 'active' && device.platform === 'ios' && device.service === 'apns'
  );
  const parent = entries.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const union = (left: number, right: number) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) {
      parent[rightRoot] = leftRoot;
    }
  };
  const keyOwners = new Map<string, number>();
  entries.forEach(({ device }, index) => {
    for (const { key } of getPushInstallationIdentityKeys(device)) {
      const owner = keyOwners.get(key);
      if (owner === undefined) {
        keyOwners.set(key, index);
      } else {
        union(index, owner);
      }
    }
  });

  const groups = new Map<number, number[]>();
  entries.forEach((_, index) => {
    const root = find(index);
    const group = groups.get(root) ?? [];
    group.push(index);
    groups.set(root, group);
  });

  const decisions = new Map<string, APNsDeliveryDecision>();
  for (const indexes of groups.values()) {
    const ordered = indexes.slice().sort((left, right) => {
      const leftDevice = entries[left].device;
      const rightDevice = entries[right].device;
      const updatedDelta =
        (Date.parse(rightDevice.updatedAt || rightDevice.createdAt) || 0) -
        (Date.parse(leftDevice.updatedAt || leftDevice.createdAt) || 0);
      return updatedDelta || rightDevice.deviceId.localeCompare(leftDevice.deviceId);
    });
    const selectedDeviceId = entries[ordered[0]].device.deviceId;
    const identitySources = Array.from(
      new Set(
        indexes.flatMap(index =>
          getPushInstallationIdentityKeys(entries[index].device).map(identity => identity.source)
        )
      )
    );
    for (const index of indexes) {
      const deviceId = entries[index].device.deviceId;
      const selected = deviceId === selectedDeviceId;
      decisions.set(deviceId, {
        selected,
        reason: selected
          ? indexes.length === 1
            ? 'selected_only_registration'
            : 'selected_latest_registration'
          : 'duplicate_installation',
        selectedDeviceId,
        identitySources,
      });
    }
  }
  return decisions;
};

const shouldExpireAPNsDevice = (result: { statusCode?: number; error?: string }): boolean =>
  result.statusCode === 410 ||
  (result.statusCode === 400 && result.error === 'BadDeviceToken') ||
  result.error === 'Unregistered';

const normalizeNotificationRecipientEmails = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const unique = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const normalized = entry.trim().toLowerCase();
    if (!normalized || !NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(normalized)) {
      continue;
    }
    unique.add(normalized);
  }
  return Array.from(unique);
};

const listActivePushDevices = async (
  pushDevices: KVNamespace,
  deps: Pick<
    PushNotificationManagementWorkerDependencies,
    'pushDevicePrefix' | 'pushUserDevicesPrefix'
  >,
  userIds: string[]
): Promise<PushDeviceEntry[]> => {
  const entries: PushDeviceEntry[] = [];
  for (const userId of userIds) {
    const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';
    if (!normalizedUserId) {
      continue;
    }
    const existingDevices = await pushDevices.get(
      `${deps.pushUserDevicesPrefix}${normalizedUserId}`
    );
    if (!existingDevices) {
      continue;
    }
    const deviceIds: string[] = JSON.parse(existingDevices);
    for (const deviceId of deviceIds) {
      const deviceData = await pushDevices.get(
        `${deps.pushDevicePrefix}${normalizedUserId}:${deviceId}`
      );
      if (!deviceData) {
        continue;
      }
      const device = JSON.parse(deviceData) as RegisteredPushDevice;
      if (device.status === 'active') {
        entries.push({ userId: normalizedUserId, device });
      }
    }
  }
  return entries;
};

export const createPushNotificationManagementWorker = (
  deps: PushNotificationManagementWorkerDependencies
) => {
  const app = new Hono<{ Bindings: PushNotificationManagementBindings }>();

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
      if (body.apnsEnvironment !== undefined && !isAPNsEnvironment(body.apnsEnvironment)) {
        return c.json(
          {
            success: false,
            error: 'apnsEnvironment must be development or production',
          },
          400
        );
      }

      const tokenHash = await deps.hashToken(body.pushToken);
      const tokenKey = `${deps.pushTokenToDevicePrefix}${tokenHash}`;
      const pushDevices = (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES;
      const existingMapping = await pushDevices.get(tokenKey);

      const now = new Date().toISOString();
      const service =
        body.service ??
        (body.platform === 'ios' ? 'apns' : body.platform === 'web' ? 'webpush' : 'fcm');
      const userDevicesKey = `${deps.pushUserDevicesPrefix}${userId}`;
      const existingDevices = await pushDevices.get(userDevicesKey);
      const storedDeviceIds: string[] = existingDevices ? JSON.parse(existingDevices) : [];
      const deviceIds: string[] = [];
      const storedDevices = new Map<string, RegisteredPushDevice>();
      for (const storedDeviceId of storedDeviceIds) {
        const storedDeviceData = await pushDevices.get(
          `${deps.pushDevicePrefix}${userId}:${storedDeviceId}`
        );
        if (!storedDeviceData) {
          continue;
        }
        try {
          const storedDevice = JSON.parse(storedDeviceData) as RegisteredPushDevice;
          if (!storedDevices.has(storedDeviceId)) {
            storedDevices.set(storedDeviceId, storedDevice);
            deviceIds.push(storedDeviceId);
          }
        } catch (error) {
          console.warn('⚠️ [Push] Failed to parse stored device record:', error);
        }
      }

      let deviceId: string;
      let isUpdate = false;
      let existingDevice: RegisteredPushDevice | null = null;

      if (body.installationId) {
        // A stable installation identity produces one stable storage key. This makes concurrent
        // token refreshes converge on the same record instead of creating multiple active devices.
        deviceId = await getInstallationDeviceId(deps, userId, body.platform, body.installationId);
        existingDevice = storedDevices.get(deviceId) ?? null;
        isUpdate = existingDevice !== null;
      } else if (existingMapping) {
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

      if (isUpdate && !existingDevice) {
        const deviceKey = `${deps.pushDevicePrefix}${userId}:${deviceId}`;
        const deviceData = await pushDevices.get(deviceKey);
        if (deviceData) {
          try {
            existingDevice = JSON.parse(deviceData) as RegisteredPushDevice;
          } catch (error) {
            console.warn('⚠️ [Push] Failed to parse existing device record:', error);
          }
        }
      }

      const obsoleteDevices: RegisteredPushDevice[] = [];
      if (body.installationId) {
        for (const [candidateId, candidate] of storedDevices) {
          if (candidateId === deviceId) {
            continue;
          }
          if (
            candidate.platform === body.platform &&
            candidate.installationId === body.installationId
          ) {
            obsoleteDevices.push(candidate);
          }
        }
      } else {
        const hasIncomingFallbackIdentity = Boolean(
          body.deviceFingerprint || body.encryptionPublicKey
        );
        for (const [candidateId, candidate] of storedDevices) {
          if (candidateId === deviceId || !hasIncomingFallbackIdentity) {
            continue;
          }
          const isSameInstallation =
            candidate.platform === body.platform &&
            candidate.service === service &&
            ((body.deviceFingerprint && candidate.deviceFingerprint === body.deviceFingerprint) ||
              (body.encryptionPublicKey &&
                candidate.encryptionPublicKey === body.encryptionPublicKey));
          if (isSameInstallation) {
            obsoleteDevices.push(candidate);
          }
        }
      }

      if (existingDevice?.pushToken && existingDevice.pushToken !== body.pushToken) {
        await deleteTokenIndexIfOwnedByDevice(pushDevices, deps, userId, existingDevice);
      }
      for (const obsoleteDevice of obsoleteDevices) {
        if (obsoleteDevice.deviceId === deviceId) {
          continue;
        }
        await deleteTokenIndexIfOwnedByDevice(pushDevices, deps, userId, obsoleteDevice);
        await pushDevices.delete(`${deps.pushDevicePrefix}${userId}:${obsoleteDevice.deviceId}`);
      }

      const device: RegisteredPushDevice = {
        deviceId,
        userEmail,
        pushToken: body.pushToken,
        platform: body.platform,
        service,
        deviceLabel: body.deviceLabel,
        installationId: body.installationId ?? existingDevice?.installationId ?? null,
        apnsEnvironment:
          body.platform === 'ios' && service === 'apns'
            ? (body.apnsEnvironment ?? existingDevice?.apnsEnvironment ?? null)
            : null,
        deviceFingerprint: body.deviceFingerprint ?? null,
        encryptionPublicKey:
          typeof body.encryptionPublicKey === 'string'
            ? body.encryptionPublicKey
            : (existingDevice?.encryptionPublicKey ?? null),
        webPushKeys: body.webPushKeys ?? existingDevice?.webPushKeys ?? null,
        appVersion: body.appVersion ?? null,
        osVersion: body.osVersion ?? null,
        createdAt: existingDevice?.createdAt ?? now,
        updatedAt: now,
        lastNotificationAt: null,
        status: 'active',
      };

      const deviceKey = `${deps.pushDevicePrefix}${userId}:${deviceId}`;
      await pushDevices.put(deviceKey, JSON.stringify(device));
      await pushDevices.put(tokenKey, `${userId}:${deviceId}`);

      const obsoleteDeviceIds = new Set(obsoleteDevices.map(candidate => candidate.deviceId));
      const updatedDeviceIds = deviceIds.filter(
        candidateId => candidateId !== deviceId && !obsoleteDeviceIds.has(candidateId)
      );
      updatedDeviceIds.push(deviceId);
      await pushDevices.put(userDevicesKey, JSON.stringify(updatedDeviceIds));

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

      const recipientEmails = normalizeNotificationRecipientEmails(
        new URL(c.req.url).searchParams.getAll('recipientEmail')
      );
      const recipients = await deps.resolveAuthorizedNotificationRecipients(
        c.env,
        authenticatedUser ?? { id: userId },
        recipientEmails,
        (c as Context).get('managedDeviceAuth')?.ok === true
          ? { deviceId: (c as Context).get('managedDeviceAuth').deviceId }
          : undefined
      );
      if (recipientEmails.length > 0 && recipients.length === 0) {
        return c.json({ success: false, error: 'No authorized recipients resolved' }, 403);
      }
      const pushDevices = (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES;
      const devices = await listActivePushDevices(
        pushDevices,
        deps,
        recipients.map(recipient => recipient.userId)
      );

      return c.json({
        success: true,
        devices: devices.map(entry => entry.device),
      });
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

  app.get('/me/push/notifications/stream', deps.requireAuth, async c => {
    const userId = getAuthenticatedUser(c)?.id;
    if (!userId) return c.json({ error: 'Unauthorized' }, 403);
    const url = new URL(c.req.url);
    const after = url.searchParams.get('after');
    if (
      [...url.searchParams.keys()].some(key => key !== 'after') ||
      url.searchParams.getAll('after').length > 1 ||
      (after?.length ?? 0) > 128
    ) {
      return c.json({ error: 'Invalid query parameters' }, 400);
    }
    const stub = notificationEventStub(c.env as NotificationEventEnv, userId);
    if (!stub) return c.json({ error: 'Notification stream unavailable' }, 503);
    const target = new URL('https://notification-events.internal/events');
    if (after) target.searchParams.set('after', after);
    return notificationEventStream(stub, target, c.req.raw.signal);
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

  app.get('/me/push/notifications', deps.requireAuth, async c => {
    try {
      const userId = getAuthenticatedUser(c)?.id;
      if (!userId) {
        return c.json({ success: false, error: 'Missing authentication data' }, 403);
      }
      const requestedLimit = Number.parseInt(c.req.query('limit') ?? '50', 10);
      const limit = Number.isFinite(requestedLimit)
        ? Math.min(Math.max(requestedLimit, 1), PUSH_NOTIFICATION_AUDIT_LIMIT)
        : 50;
      const history = notificationEventStub(c.env as NotificationEventEnv, userId);
      if (history) {
        const target = new URL('https://notification-events.internal/history');
        target.searchParams.set('userId', userId);
        target.searchParams.set('limit', String(limit));
        try {
          const response = await history.fetch(target.toString(), {
            method: 'GET',
            signal: AbortSignal.timeout(
              5_000
            ) as unknown as import('@cloudflare/workers-types').AbortSignal,
          });
          if (!response.ok)
            throw new Error(`Notification history unavailable (${response.status})`);
          const result = (await response.json()) as {
            notifications: PushNotificationAuditRecord[];
          };
          return c.json({ success: true, notifications: result.notifications });
        } catch (error) {
          console.warn('[Push] Notification history unavailable; using legacy history', error);
        }
      }
      const pushDevices = (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES;
      const prefix = `${PUSH_NOTIFICATION_AUDIT_PREFIX}${userId}:`;
      const listed = await pushDevices.list({ prefix, limit });
      const records = (
        await Promise.all(
          listed.keys.map(async entry => {
            const stored = await pushDevices.get(entry.name);
            if (!stored) return null;
            try {
              return JSON.parse(stored) as PushNotificationAuditRecord;
            } catch {
              return null;
            }
          })
        )
      ).filter((record): record is PushNotificationAuditRecord => record !== null);
      return c.json({
        success: true,
        notifications: records,
      });
    } catch (error) {
      console.error('❌ [Push] Notification audit read error:', error);
      return c.json({ success: false, error: 'Failed to read notification audit log' }, 500);
    }
  });

  app.get('/me/push/preferences', deps.requireAuth, async c => {
    const userId = getAuthenticatedUser(c)?.id;
    if (!userId) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }
    const pushDevices = (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES;
    const stored = await pushDevices.get(`${PUSH_NOTIFICATION_PREFERENCES_PREFIX}${userId}`);
    const preferences = normalizePushNotificationPreferences(stored ? JSON.parse(stored) : null);
    return c.json({ success: true, preferences });
  });

  app.put('/me/push/preferences', deps.requireAuth, async c => {
    const userId = getAuthenticatedUser(c)?.id;
    if (!userId) {
      return c.json({ success: false, error: 'Missing authentication data' }, 403);
    }
    const body = await c.req.json<{ preferences?: unknown }>().catch(() => null);
    if (
      !body ||
      Object.keys(body).some(key => key !== 'preferences') ||
      !body.preferences ||
      typeof body.preferences !== 'object' ||
      Array.isArray(body.preferences)
    ) {
      return c.json({ success: false, error: 'Expected a preferences object' }, 400);
    }
    const updates = body.preferences as Record<string, unknown>;
    if (
      !Object.keys(updates).length ||
      Object.entries(updates).some(
        ([key, value]) =>
          !Object.prototype.hasOwnProperty.call(DEFAULT_PUSH_NOTIFICATION_PREFERENCES, key) ||
          typeof value !== 'boolean'
      )
    ) {
      return c.json({ success: false, error: 'Unknown preference or non-boolean value' }, 400);
    }
    const pushDevices = (c.env as { PUSH_DEVICES: KVNamespace }).PUSH_DEVICES;
    const stored = await pushDevices.get(`${PUSH_NOTIFICATION_PREFERENCES_PREFIX}${userId}`);
    const preferences = normalizePushNotificationPreferences({
      ...normalizePushNotificationPreferences(stored ? JSON.parse(stored) : null),
      ...updates,
    });
    await pushDevices.put(
      `${PUSH_NOTIFICATION_PREFERENCES_PREFIX}${userId}`,
      JSON.stringify(preferences)
    );
    return c.json({ success: true, preferences });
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
        USER_NOTIFICATION_EVENTS?: NotificationEventEnv['USER_NOTIFICATION_EVENTS'];
        APNS_KEY?: string;
        APNS_KEY_ID?: string;
        APNS_TEAM_ID?: string;
      };
      const hasApnsConfig = !!(env.APNS_KEY && env.APNS_KEY_ID && env.APNS_TEAM_ID);
      const hasFcmConfig = deps.resolveFcmServiceAccount(c.env) !== null;
      const hasWebPushConfig = deps.resolveWebPushPublicKey(c.env) !== null;

      const body = await c.req.json<{
        payload?: PushNotificationPayload;
        perDevicePayloads?: Array<{
          deviceId: string;
          payload: PushNotificationPayload;
        }>;
        encryptedAssets?: Array<{
          assetId: string;
          token: string;
          blob: unknown;
        }>;
        recipientEmails?: string[];
      }>();

      if (!body.payload && (!body.perDevicePayloads || body.perDevicePayloads.length === 0)) {
        return c.json({ success: false, error: 'payload or perDevicePayloads is required' }, 400);
      }

      const verifiedDevice = (c as Context).get('managedDeviceAuth') as
        | { ok?: boolean; deviceId?: string }
        | undefined;
      const verifiedDeviceId = verifiedDevice?.ok === true ? verifiedDevice.deviceId : undefined;
      const payloads = [
        body.payload,
        ...(body.perDevicePayloads ?? []).map(entry => entry.payload),
      ].filter((payload): payload is PushNotificationPayload => Boolean(payload));
      if (new Set(payloads.map(payload => payload.data?.agentId ?? '')).size > 1) {
        return c.json(
          { success: false, error: 'Notification payloads must use the same source agent' },
          400
        );
      }
      // Validate every source scope before asset writes, audit persistence, or delivery.
      try {
        for (const payload of [
          body.payload,
          ...(body.perDevicePayloads ?? []).map(entry => entry.payload),
        ]) {
          if (payload) await resolveVerifiedNotificationSource(c.env, verifiedDeviceId, payload.data?.agentId);
        }
      } catch {
        return c.json(
          {
            success: false,
            error: 'Notification agent is not assigned to the authenticated device',
          },
          403
        );
      }

      const recipientEmails = normalizeNotificationRecipientEmails(body.recipientEmails);
      const recipients = await deps.resolveAuthorizedNotificationRecipients(
        c.env,
        authenticatedUser ?? { id: userId },
        recipientEmails,
        verifiedDeviceId
          ? {
              deviceId: verifiedDeviceId,
              agentId: (body.payload ?? body.perDevicePayloads?.[0]?.payload)?.data?.agentId,
            }
          : undefined
      );
      if (recipientEmails.length > 0 && recipients.length === 0) {
        return c.json({ success: false, error: 'No authorized recipients resolved' }, 403);
      }

      const deviceEntries = await listActivePushDevices(
        env.PUSH_DEVICES,
        deps,
        recipients.map(recipient => recipient.userId)
      );
      if (deviceEntries.length === 0) {
        const auditPayload = body.payload ?? body.perDevicePayloads?.[0]?.payload;
        if (auditPayload) {
          await Promise.all(
            recipients.map(recipient =>
              persistPushNotificationAuditRecord(
                env.PUSH_DEVICES,
                recipient.userId,
                auditPayload,
                [],
                env
              )
            )
          );
        }
        return c.json({ success: true, sent: 0, results: [] });
      }

      if (body.encryptedAssets?.length) {
        if (body.encryptedAssets.length > 16) {
          return c.json({ success: false, error: 'Too many encrypted images' }, 413);
        }
        const seenAssetIds = new Set<string>();
        const assetsToStore: Array<{
          assetId: string;
          token: string;
          blob: Record<string, unknown>;
        }> = [];
        for (const asset of body.encryptedAssets) {
          const blob = asset?.blob;
          if (
            !asset ||
            !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(asset.assetId) ||
            typeof asset.token !== 'string' ||
            asset.token.length < 24 ||
            seenAssetIds.has(asset.assetId) ||
            !blob ||
            typeof blob !== 'object' ||
            Array.isArray(blob)
          ) {
            return c.json({ success: false, error: 'Invalid encrypted image' }, 400);
          }
          const image = blob as Record<string, unknown>;
          if (
            image._aglitEncryptedBlob !== true ||
            typeof image.senderPublicKey !== 'string' ||
            !image.senderPublicKey ||
            !image.envelope ||
            typeof image.envelope !== 'object' ||
            typeof image.mimeType !== 'string' ||
            !image.mimeType.startsWith('image/') ||
            new TextEncoder().encode(JSON.stringify(image)).byteLength >
              PUSH_ENCRYPTED_ASSET_MAX_JSON_BYTES
          ) {
            return c.json({ success: false, error: 'Invalid encrypted image' }, 400);
          }
          const referenced = body.perDevicePayloads?.some(entry => {
            try {
              const url = new URL(entry.payload.imageUrl ?? '');
              return (
                url.pathname.endsWith(`/notification-assets/${asset.assetId}`) &&
                url.searchParams.get('token') === asset.token
              );
            } catch {
              return false;
            }
          });
          if (!referenced) {
            return c.json({ success: false, error: 'Unreferenced encrypted image' }, 400);
          }
          seenAssetIds.add(asset.assetId);
          assetsToStore.push({
            assetId: asset.assetId,
            token: asset.token,
            blob: image,
          });
        }
        // Persist before APNs accepts the push. The notification service
        // extension can then fetch the ciphertext even if the desktop stalls.
        try {
          await Promise.all(
            assetsToStore.map(async asset =>
              env.PUSH_DEVICES.put(
                `${PUSH_ENCRYPTED_ASSET_PREFIX}${asset.assetId}`,
                JSON.stringify({
                  tokenHash: await hashPushEncryptedAssetToken(asset.token),
                  blob: asset.blob,
                }),
                { expirationTtl: PUSH_ENCRYPTED_ASSET_TTL_SECONDS }
              )
            )
          );
        } catch (error) {
          // The desktop persists the same encrypted capability. Keep that
          // delivery path available if central storage is unhealthy.
          console.warn('[Push] Encrypted image staging failed; using desktop fallback:', error);
        }
      }

      const results: Array<{
        deviceId: string;
        success: boolean;
        error?: string;
        suppressed?: boolean;
        selected?: boolean;
        reason?: string;
        selectedDeviceId?: string;
        identitySources?: PushInstallationIdentitySource[];
      }> = [];
      let successCount = 0;
      const perDevicePayloadMap = new Map<string, PushNotificationPayload>();
      if (body.perDevicePayloads) {
        for (const entry of body.perDevicePayloads) {
          if (entry && typeof entry.deviceId === 'string' && entry.payload) {
            perDevicePayloadMap.set(entry.deviceId, entry.payload);
          }
        }
      }
      const preferenceCache = new Map<string, PushNotificationPreferences>();
      const getPreferences = async (recipientUserId: string) => {
        const cached = preferenceCache.get(recipientUserId);
        if (cached) return cached;
        const stored = await env.PUSH_DEVICES.get(
          `${PUSH_NOTIFICATION_PREFERENCES_PREFIX}${recipientUserId}`
        );
        const preferences = normalizePushNotificationPreferences(
          stored ? JSON.parse(stored) : null
        );
        preferenceCache.set(recipientUserId, preferences);
        return preferences;
      };

      const apnsDeliveryDecisions = resolveAPNsDeliveryDecisions(deviceEntries);

      const persistLatestNotification = async (
        recipientUserId: string,
        payload: PushNotificationPayload
      ) => {
        const latestKey = `${deps.pushLatestNotificationPrefix}${recipientUserId}`;
        await env.PUSH_DEVICES.put(
          latestKey,
          JSON.stringify(buildLatestNotificationRecord(payload)),
          {
            expirationTtl: 60 * 60 * 24 * 7,
          }
        );
      };
      const persistedLatestRecipients = new Set<string>();
      const persistDeliveryHeartbeat = async (deviceKey: string, device: RegisteredPushDevice) => {
        const now = Date.now();
        const previous = Date.parse(device.lastNotificationAt ?? '');
        // Exact delivery times live in audit history. This diagnostic timestamp
        // does not authorize delivery or select/expire a device.
        if (
          Number.isFinite(previous) &&
          now >= previous &&
          now - previous < PUSH_DELIVERY_HEARTBEAT_MS
        )
          return;
        device.lastNotificationAt = new Date(now).toISOString();
        await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
      };
      const persistLatestNotificationOnce = async (
        recipientUserId: string,
        payload: PushNotificationPayload
      ) => {
        if (persistedLatestRecipients.has(recipientUserId)) {
          return;
        }
        persistedLatestRecipients.add(recipientUserId);
        try {
          await persistLatestNotification(recipientUserId, payload);
        } catch (error) {
          console.warn('⚠️ [Push] Failed to persist latest notification audit record:', error);
        }
      };

      const logDeliveryAudit = (
        recipientUserId: string,
        device: RegisteredPushDevice,
        payload: PushNotificationPayload,
        decision: 'selected' | 'suppressed',
        reason: string,
        details: {
          selectedDeviceId?: string;
          identitySources?: PushInstallationIdentitySource[];
        } = {}
      ) => {
        console.info(
          '🔔 [Push Delivery Audit]',
          JSON.stringify({
            notificationType: payload.type,
            taskId: payload.data?.taskId ?? null,
            ticketId: payload.data?.ticketId ?? null,
            recipientUserId,
            deviceId: device.deviceId,
            deviceLabel: device.deviceLabel,
            platform: device.platform,
            service: device.service,
            apnsEnvironment: device.apnsEnvironment ?? null,
            decision,
            reason,
            selectedDeviceId: details.selectedDeviceId ?? null,
            identitySources: details.identitySources ?? [],
          })
        );
      };
      for (const { userId: recipientUserId, device } of deviceEntries) {
        const deviceId = device.deviceId;
        const deviceKey = `${deps.pushDevicePrefix}${recipientUserId}:${deviceId}`;

        const payloadForDevice = perDevicePayloadMap.get(deviceId) ?? body.payload;
        if (!payloadForDevice) {
          results.push({
            deviceId,
            success: false,
            selected: false,
            reason: 'missing_per_device_payload',
            error: 'No encrypted notification payload was supplied for this target',
          });
          continue;
        }
        const preferences = await getPreferences(recipientUserId);
        const preferenceCategory = resolvePushPreferenceCategory(payloadForDevice);
        const source = await resolveVerifiedNotificationSource(
          c.env, verifiedDeviceId,
          payloadForDevice.data?.agentId
        );
        const disabled =
          disabledNotificationPreference(preferences, source, payloadForDevice.type) ??
          (!preferences[preferenceCategory] ? preferenceCategory : undefined);
        if (disabled) {
          const reason = `preference_disabled:${disabled}`;
          results.push({
            deviceId,
            success: true,
            suppressed: true,
            selected: false,
            reason,
          });
          logDeliveryAudit(recipientUserId, device, payloadForDevice, 'suppressed', reason);
          continue;
        }

        if (device.platform === 'ios' && device.service === 'apns') {
          const deliveryDecision = apnsDeliveryDecisions.get(deviceId);
          if (!deliveryDecision?.selected) {
            results.push({
              deviceId,
              success: true,
              suppressed: true,
              selected: false,
              reason: 'duplicate_installation',
              selectedDeviceId: deliveryDecision?.selectedDeviceId,
              identitySources: deliveryDecision?.identitySources,
            });
            logDeliveryAudit(
              recipientUserId,
              device,
              payloadForDevice,
              'suppressed',
              'duplicate_installation',
              deliveryDecision
            );
            continue;
          }
          logDeliveryAudit(
            recipientUserId,
            device,
            payloadForDevice,
            'selected',
            deliveryDecision.reason,
            deliveryDecision
          );

          if (!hasApnsConfig) {
            results.push({
              deviceId,
              success: false,
              error: 'APNs not configured on server',
            });
            continue;
          }

          const cleanToken = device.pushToken.replace(/[<>\s]/g, '');
          const apnsPayload = deps.buildAPNsPayload(payloadForDevice);
          const result = await deps.sendAPNsNotification(
            c.env,
            cleanToken,
            apnsPayload,
            device.apnsEnvironment
          );

          if (result.success) {
            successCount += 1;
            results.push({ deviceId, success: true });
            await persistLatestNotificationOnce(recipientUserId, payloadForDevice);
            await persistDeliveryHeartbeat(deviceKey, device);
          } else {
            results.push({ deviceId, success: false, error: result.error });
            if (shouldExpireAPNsDevice(result)) {
              device.status = 'expired';
              await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
            }
          }
          continue;
        }

        if (device.platform === 'android' && device.service === 'fcm') {
          if (!hasFcmConfig) {
            results.push({
              deviceId,
              success: false,
              error: 'FCM not configured on server',
            });
            continue;
          }

          const result = await deps.sendFcmNotification(c.env, device.pushToken, payloadForDevice);
          if (result.success) {
            successCount += 1;
            results.push({ deviceId, success: true });
            await persistLatestNotificationOnce(recipientUserId, payloadForDevice);
            await persistDeliveryHeartbeat(deviceKey, device);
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
            results.push({
              deviceId,
              success: false,
              error: 'Web Push not configured on server',
            });
            continue;
          }

          await persistLatestNotificationOnce(recipientUserId, payloadForDevice);

          const result = await deps.sendWebPushNotification(
            c.env,
            device.pushToken,
            payloadForDevice,
            device.webPushKeys ?? null
          );
          if (result.success) {
            successCount += 1;
            results.push({ deviceId, success: true });
            await persistDeliveryHeartbeat(deviceKey, device);
          } else {
            results.push({ deviceId, success: false, error: result.error });
            if (result.statusCode === 404 || result.statusCode === 410) {
              device.status = 'expired';
              await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
            }
          }
        }
      }

      await Promise.all(
        recipients.map(async recipient => {
          const recipientEntries = deviceEntries.filter(entry => entry.userId === recipient.userId);
          const attempts: PushNotificationAuditAttempt[] = recipientEntries.map(({ device }) => {
            const result = results.find(candidate => candidate.deviceId === device.deviceId);
            return {
              deviceId: device.deviceId,
              platform: device.platform,
              service: device.service,
              success: result?.success ?? false,
              suppressed: result?.suppressed,
              reason: result?.reason,
              error: result?.error,
            };
          });
          const firstDeviceId = recipientEntries[0]?.device.deviceId;
          const auditPayload =
            body.payload ??
            (firstDeviceId ? perDevicePayloadMap.get(firstDeviceId) : undefined) ??
            body.perDevicePayloads?.[0]?.payload;
          if (auditPayload) {
            await persistPushNotificationAuditRecord(
              env.PUSH_DEVICES,
              recipient.userId,
              auditPayload,
              attempts,
              env
            );
          }
        })
      );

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
