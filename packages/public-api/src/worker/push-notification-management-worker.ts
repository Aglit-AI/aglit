import { buildNativeChatSessionLink, isDesktopChatCategory, readChatSessionTarget } from '@aglit-ai/types';
import { parseNotificationHistoryCursor } from './notification-history-index';
import { persistNotificationAuditRecord } from './notification-history-delivery';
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
import { enrolledComputerIdentity, type ComputerIdentity } from './computer-identity';
import { teamExtension } from './team-extension';

import {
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
  DOMAIN_NAME?: string;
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
    source?: { deviceId: string; employeeId?: string }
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
const PRIVATE_PUSH_TITLE = 'Aglit AI';
const PRIVATE_PUSH_BODY = 'Open Aglit to view this notification.';
const PRIVATE_PUSH_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const PRIVATE_PUSH_TYPES = new Set([
  'sign_in_requested',
  'tool_approval_required', 'task_clarification_required', 'task_created',
  'task_updated', 'agent_message', 'session_completed', 'session_error',
  'todo_completed', 'todo_cancelled',
]);
const PRIVATE_PUSH_DATA_KEYS = new Set([
  'employeeId', 'sessionId', 'deviceId', 'id', 'taskId', 'eventId',
  'attentionKind', 'preferenceCategory', 'createdAt',
  'allowedNotificationRecipientEmails', 'deepLink', 'encryptedPayload',
]);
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
  taskReassigned: boolean;
  handoffFailures: boolean;
  handoffSettled: boolean;
  stalledChats: boolean;
  reviews: boolean;
  teamInvitations: boolean;
  employeeHealth: boolean;
  pipelineHealth: boolean;
  hostHealth: boolean;
  emailNotifications: boolean;
};

const DEFAULT_PUSH_NOTIFICATION_PREFERENCES: PushNotificationPreferences = {
  notificationsFromICs: true,
  notificationsFromManagers: true,
  crossAgentCommunication: false,
  taskCreated: false,
  taskCompleted: true,
  taskUpdates: false,
  todoCompleted: true,
  todoCancelled: false,
  approvals: true,
  clarifications: true,
  chatReplies: false,
  taskReassigned: false,
  handoffFailures: false,
  handoffSettled: false,
  stalledChats: false,
  reviews: true,
  teamInvitations: false,
  employeeHealth: false,
  pipelineHealth: false,
  hostHealth: false,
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

const MAX_PUSH_DIAGNOSTIC_CHARS = 8 * 1024;

const getAuthenticatedUser = (c: Context): AuthenticatedUserLike | undefined =>
  c.get('authenticatedUser') as AuthenticatedUserLike | undefined;

const verifiedManagedPushSource = async (c: Context) => {
  const device = c.get('managedDeviceAuth') as
    | { ok?: boolean; deviceId?: string; ownerUserId?: string }
    | undefined;
  if (device?.ok !== true || !device.deviceId) return null;
  try {
    const identity = await enrolledComputerIdentity(c.env, device.deviceId, { requireEnabled: true });
    if (!identity || identity.ownerUserId !== device.ownerUserId ||
        identity.ownerUserId !== getAuthenticatedUser(c)?.id) return null;
    return identity;
  } catch {
    return null;
  }
};

/** Whether everyone addressed is in this chat's current squad. Without the team extension nobody else is. */
const permitsSquadDelivery = async (c: Context, source: ComputerIdentity | null, sessionId: unknown, emails: readonly string[]) =>
  await teamExtension()?.squads.permitsDelivery(c, source, sessionId, emails) ?? false;

const hasSignedPushCiphertext = (
  value: unknown,
  sourceDeviceId: string,
  allowedKeys: ReadonlySet<string>,
  maxCiphertextLength = 4096
): boolean => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const encrypted = value as Record<string, unknown>;
  const envelope = encrypted.envelope as Record<string, unknown> | undefined;
  const authentication = encrypted.authentication as Record<string, unknown> | undefined;
  const now = Date.now();
  return Boolean(Object.keys(encrypted).every(key => allowedKeys.has(key)) &&
    typeof encrypted.senderPublicKey === 'string' &&
    /^[A-Za-z0-9+/=]{100,256}$/.test(encrypted.senderPublicKey) &&
    envelope && !Array.isArray(envelope) && envelope._aglitEncrypted === true &&
    Object.keys(envelope).every(key => ['_aglitEncrypted', 'algorithm', 'nonce', 'ciphertext'].includes(key)) &&
    envelope.algorithm === 'AES-256-GCM' &&
    typeof envelope.nonce === 'string' && /^[A-Za-z0-9+/]{16}$/.test(envelope.nonce) &&
    typeof envelope.ciphertext === 'string' &&
    envelope.ciphertext.length >= 24 && envelope.ciphertext.length <= maxCiphertextLength &&
    /^[A-Za-z0-9+/=]+$/.test(envelope.ciphertext) &&
    authentication && !Array.isArray(authentication) && authentication.version === 1 &&
    Object.keys(authentication).every(key => [
      'version', 'sourceDeviceId', 'recipientAccountHash', 'recipientKeyFingerprint',
      'createdAt', 'expiresAt', 'messageId', 'signature',
    ].includes(key)) &&
    authentication.sourceDeviceId === sourceDeviceId &&
    typeof authentication.recipientAccountHash === 'string' &&
    /^[0-9a-f]{64}$/.test(authentication.recipientAccountHash) &&
    typeof authentication.recipientKeyFingerprint === 'string' &&
    /^[0-9a-f]{64}$/.test(authentication.recipientKeyFingerprint) &&
    typeof authentication.createdAt === 'number' && Number.isSafeInteger(authentication.createdAt) &&
    typeof authentication.expiresAt === 'number' && Number.isSafeInteger(authentication.expiresAt) &&
    authentication.createdAt <= now + 60_000 && authentication.expiresAt > now &&
    authentication.expiresAt > authentication.createdAt &&
    authentication.expiresAt - authentication.createdAt <= 24 * 60 * 60_000 &&
    typeof authentication.messageId === 'string' &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(authentication.messageId) &&
    typeof authentication.signature === 'string' &&
    /^[A-Za-z0-9+/=]{100,1024}$/.test(authentication.signature));
};

const isPrivatePushEnvelope = (
  payload: PushNotificationPayload,
  sourceDeviceId: string,
  sourceEmployeeId: string | undefined,
  allowedImageOrigins: ReadonlySet<string>
): boolean => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      !PRIVATE_PUSH_TYPES.has(payload.type) ||
      payload.title !== PRIVATE_PUSH_TITLE || payload.body !== PRIVATE_PUSH_BODY ||
      payload.actionable !== false || payload.category !== undefined ||
      (payload.autoDismiss !== undefined && typeof payload.autoDismiss !== 'boolean') ||
      new TextEncoder().encode(JSON.stringify(payload)).byteLength > 8192 ||
      Object.keys(payload).some(key =>
        !['type', 'title', 'body', 'actionable', 'autoDismiss', 'imageUrl', 'data'].includes(key))) return false;
  const data = payload.data as Record<string, unknown> | undefined;
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
      (data.deviceId !== undefined && data.deviceId !== sourceDeviceId) ||
      (sourceEmployeeId !== undefined && data.employeeId !== sourceEmployeeId &&
        !(['session_error', 'sign_in_requested'].includes(payload.type) && data.employeeId === undefined)) ||
      (data.employeeId === undefined &&
        !['session_error', 'sign_in_requested'].includes(payload.type)) ||
      Object.keys(data).some(key => !PRIVATE_PUSH_DATA_KEYS.has(key))) return false;
  for (const key of ['employeeId', 'sessionId', 'deviceId', 'id', 'taskId', 'eventId']) {
    const value = data[key];
    if (value !== undefined && (typeof value !== 'string' || !PRIVATE_PUSH_ID.test(value))) return false;
  }
  if (data.attentionKind !== undefined && (typeof data.attentionKind !== 'string' ||
      !/^[a-z_]{1,40}$/.test(data.attentionKind))) return false;
  if (data.preferenceCategory !== undefined && (typeof data.preferenceCategory !== 'string' ||
      !Object.hasOwn(DEFAULT_PUSH_NOTIFICATION_PREFERENCES, data.preferenceCategory))) return false;
  if (data.createdAt !== undefined &&
      (typeof data.createdAt !== 'string' || !Number.isFinite(Date.parse(data.createdAt)) ||
        new Date(data.createdAt).toISOString() !== data.createdAt)) return false;
  if (data.allowedNotificationRecipientEmails !== undefined &&
      (!Array.isArray(data.allowedNotificationRecipientEmails) ||
        data.allowedNotificationRecipientEmails.length > 50 ||
        data.allowedNotificationRecipientEmails.some(email =>
          typeof email !== 'string' || !NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(email)))) return false;
  const chat = readChatSessionTarget(data);
  const expectedDeepLink = chat ? buildNativeChatSessionLink(chat) : undefined;
  if (data.deepLink !== expectedDeepLink) return false;
  if (payload.imageUrl !== undefined) {
    if (typeof payload.imageUrl !== 'string') return false;
    try {
      const imageUrl = new URL(payload.imageUrl);
      if (imageUrl.protocol !== 'https:' ||
          !allowedImageOrigins.has(imageUrl.origin) ||
          imageUrl.username || imageUrl.password || imageUrl.hash ||
          !/^\/remote-access\/api\/notification-assets\/[0-9a-f-]{36}$/i.test(imageUrl.pathname) ||
          [...imageUrl.searchParams.keys()].some(key => key !== 'token' && key !== 'deviceId') ||
          imageUrl.searchParams.getAll('token').length !== 1 ||
          !/^[A-Za-z0-9_-]{32}$/.test(imageUrl.searchParams.get('token') ?? '') ||
          imageUrl.searchParams.getAll('deviceId').length > 1 ||
          (imageUrl.searchParams.has('deviceId') &&
            (typeof data.deviceId !== 'string' || imageUrl.searchParams.get('deviceId') !== data.deviceId))) return false;
    } catch { return false; }
  }
  return hasSignedPushCiphertext(
    data.encryptedPayload,
    sourceDeviceId,
    new Set(['senderPublicKey', 'envelope', 'authentication'])
  );
};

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
  const employeeId = readNonEmptyString(data.employeeId);
  const sessionId = readNonEmptyString(data.sessionId);
  const deviceId = readNonEmptyString(data.deviceId);
  if (!employeeId || !sessionId || !deviceId) return undefined;
  if (
    payload.type !== 'task_created' &&
    payload.type !== 'task_updated' &&
    payload.type !== 'session_completed' &&
    payload.type !== 'agent_message' &&
    payload.type !== 'session_error' &&
    payload.type !== 'todo_completed' &&
    payload.type !== 'todo_cancelled' &&
    payload.type !== 'task_clarification_required' &&
    payload.type !== 'tool_approval_required'
  )
    return undefined;
  const attention: PushNotificationAuditAttention = {
    employeeId,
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
  await persistNotificationAuditRecord({ ...env, PUSH_DEVICES: pushDevices }, recipientUserId, record);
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
    // Both discovery and send share the desktop's delivery deadline.
    // Bound concurrent storage reads and keep registration order stable.
    for (let start = 0; start < deviceIds.length; start += 4) {
      const records = await Promise.all(deviceIds.slice(start, start + 4).map(deviceId =>
        pushDevices.get(`${deps.pushDevicePrefix}${normalizedUserId}:${deviceId}`)
      ));
      for (const deviceData of records) {
        if (!deviceData) continue;
        const device = JSON.parse(deviceData) as RegisteredPushDevice;
        if (device.status === 'active') entries.push({ userId: normalizedUserId, device });
      }
    }
  }
  return entries;
};

export const createPushNotificationManagementWorker = (
  deps: PushNotificationManagementWorkerDependencies
) => {
  const app = new Hono<{ Bindings: PushNotificationManagementBindings }>();

  // A signed-in phone reports why push registration failed; the report only goes to the log.
  app.post('/me/push/diagnostic', deps.requireAuth, async c => {
    const userId = getAuthenticatedUser(c)?.id;
    const refuse = (reason: string, status: 400 | 403 | 413) => {
      console.warn('[Push Diagnostic] Report refused', { reason, status, userId });
      return c.json({ success: false, error: reason }, status);
    };
    if (!userId) return refuse('account_required', 403);
    if (Number(c.req.header('Content-Length') ?? 0) > MAX_PUSH_DIAGNOSTIC_CHARS) return refuse('diagnostic_too_large', 413);
    const body = await c.req.text();
    if (body.length > MAX_PUSH_DIAGNOSTIC_CHARS) return refuse('diagnostic_too_large', 413);
    let diagnostic: unknown;
    try { diagnostic = JSON.parse(body); } catch { return refuse('invalid_json', 400); }
    if (!diagnostic || typeof diagnostic !== 'object' || Array.isArray(diagnostic)) return refuse('invalid_diagnostic', 400);
    console.info('🔔 [Push Diagnostic]', userId, JSON.stringify(diagnostic));
    return c.json({ success: true, received: true });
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
      const crossRecipient = recipientEmails.some(
        email => email !== authenticatedUser?.email?.trim().toLowerCase()
      );
      const source = crossRecipient ? await verifiedManagedPushSource(c as Context) : null;
      const assignedSource = source
        ? await resolveVerifiedNotificationSource(c.env, source.deviceId)
        : undefined;
      const squadSessionId = c.req.query('squadSessionId');
      if (crossRecipient && (squadSessionId !== undefined || !assignedSource) &&
          !await permitsSquadDelivery(c, source, squadSessionId, recipientEmails)) {
        return c.json({ success: false, error: 'Authorized notification source required for recipient discovery' }, 403);
      }
      const verifiedDevice = (c as Context).get('managedDeviceAuth') as
        | { ok?: boolean; deviceId?: string }
        | undefined;
      const verifiedDeviceId = verifiedDevice?.ok === true ? verifiedDevice.deviceId : undefined;
      const recipients = await deps.resolveAuthorizedNotificationRecipients(
        c.env,
        authenticatedUser ?? { id: userId },
        recipientEmails,
        verifiedDeviceId ? { deviceId: verifiedDeviceId, employeeId: assignedSource?.employeeId } : undefined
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

      c.header('Cache-Control', 'private, no-store');
      return c.json({
        success: true,
        devices: devices.map(({ device }) => crossRecipient ? {
          deviceId: device.deviceId,
          userEmail: device.userEmail,
          pushToken: device.pushToken,
          platform: device.platform,
          service: device.service,
          deviceLabel: device.deviceLabel,
          encryptionPublicKey: device.encryptionPublicKey ?? null,
          status: device.status,
        } : device),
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

  app.post('/me/push/notifications/provider-accounts-changed', deps.requireAuth, async c => {
    const userId = getAuthenticatedUser(c)?.id;
    if (!userId) return c.json({ error: 'Unauthorized' }, 403);
    const stub = notificationEventStub(c.env as NotificationEventEnv, userId);
    if (!stub) return c.json({ error: 'Notification stream unavailable' }, 503);
    const revision = await stub.fetch('https://notification-events.internal/providers-changed', { method: 'POST' });
    if (!revision.ok) return c.json({ error: 'Provider revision unavailable' }, 503);
    return c.body(null, 204);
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
      const query = new URL(c.req.url).searchParams;
      const limit = Number(query.get('limit') ?? 50);
      const scope = query.get('scope') ?? 'all';
      const before = query.get('before');
      if ([...query.keys()].some(key => !['limit', 'scope', 'before'].includes(key)) ||
          ['limit', 'scope', 'before'].some(key => query.getAll(key).length > 1) ||
          !Number.isInteger(limit) || limit < 1 || limit > 100 ||
          !['participants', 'all'].includes(scope))
        return c.json({ success: false, error: 'Invalid notification history query' }, 400);
      try { parseNotificationHistoryCursor(before); } catch {
        return c.json({ success: false, error: 'Invalid notification cursor' }, 400);
      }
      const history = notificationEventStub(c.env as NotificationEventEnv, userId);
      if (history) {
        const target = new URL('https://notification-events.internal/history');
        target.searchParams.set('userId', userId);
        target.searchParams.set('limit', String(limit));
        target.searchParams.set('scope', scope);
        if (before) target.searchParams.set('before', before);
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
            nextCursor: string | null;
          };
          return c.json({ success: true, notifications: result.notifications, nextCursor: result.nextCursor });
        } catch (error) {
          console.warn('[Push] Indexed notification history unavailable', error);
          return c.json({ success: false, error: 'Notification history temporarily unavailable' }, 503);
        }
      }
      // Never present a truncated legacy page as a complete indexed history.
      return c.json({ success: false, error: 'Notification history unavailable' }, 503);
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

  app.post('/me/push/attention', deps.requireAuth, async c => {
    const user = getAuthenticatedUser(c);
    const source = await verifiedManagedPushSource(c as Context);
    if (!user?.id || !source) return c.json({ error: 'Signed original device required' }, 403);
    const body = await c.req.json().catch(() => null);
    const attention = body?.attention;
    const category: unknown = body?.desktopCategory;
    const desktopOnly = body?.desktopOnly === true;
    if (!body || Object.keys(body).some(key => !['recipientEmails', 'attention', 'desktopCategory', 'desktopOnly'].includes(key)) ||
        (category !== undefined && !isDesktopChatCategory(category)) ||
        (body.desktopOnly !== undefined && typeof body.desktopOnly !== 'boolean') ||
        (desktopOnly && category === undefined) ||
        !Array.isArray(body.recipientEmails) || body.recipientEmails.length === 0 ||
        body.recipientEmails.length > 50 ||
        body.recipientEmails.some((email: unknown) => typeof email !== 'string' ||
          !NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(email.trim())) ||
        !attention || typeof attention !== 'object' || Array.isArray(attention) ||
        Object.keys(attention).some(key => !['employeeId', 'sessionId', 'deviceId', 'eventId', 'createdAt', 'attentionKind'].includes(key)) ||
        !['employeeId', 'sessionId', 'deviceId'].every(key =>
          typeof attention[key] === 'string' && PRIVATE_PUSH_ID.test(attention[key])) ||
        attention.deviceId !== source.deviceId ||
        typeof attention.eventId !== 'string' || !attention.eventId.trim() ||
        attention.eventId.length > 512 || /[\u0000-\u001f]/.test(attention.eventId) ||
        !['open_window', 'reply', 'speak', 'clarification', 'approval'].includes(attention.attentionKind) ||
        typeof attention.createdAt !== 'string' || !Number.isFinite(Date.parse(attention.createdAt)) ||
        Math.abs(Date.now() - Date.parse(attention.createdAt)) > 10 * 60_000) {
      return c.json({ error: 'Invalid chat attention' }, 400);
    }
    const emails = normalizeNotificationRecipientEmails(body.recipientEmails);
    const crossRecipient = emails.some(email => email !== user.email?.trim().toLowerCase());
    const assigned = crossRecipient ? await resolveVerifiedNotificationSource(c.env, source.deviceId) : undefined;
    if (crossRecipient && ((assigned && assigned.employeeId !== attention.employeeId) ||
        ((!assigned || c.req.header('x-aglit-squad-proof')) &&
          !await permitsSquadDelivery(c, source, attention.sessionId, emails)))) {
      return c.json({ error: 'Authorized notification source required' }, 403);
    }
    const recipients = await deps.resolveAuthorizedNotificationRecipients(
      c.env, user, emails, { deviceId: source.deviceId, employeeId: assigned?.employeeId }
    );
    if (!recipients.length) return c.json({ error: 'No authorized participants' }, 403);
    // Only routing metadata enters account-wide SSE. The receiving card must still
    // authorize its original chat before revealing any conversation content.
    const record: PushNotificationAuditRecord = {
      id: 'attention:' + source.deviceId + ':' + attention.eventId,
      type: 'task_updated',
      title: 'Aglit AI',
      body: 'Chat activity',
      imageUrl: null,
      createdAt: attention.createdAt,
      outcome: 'suppressed',
      deliveredCount: 0,
      attempts: [],
      attention,
    };
    // Existing Console attention stays independent of OS preferences.
    // Only project a banner for this verified recipient, never for an entire team.
    const desktopSource = isDesktopChatCategory(category)
      ? (assigned ?? await resolveVerifiedNotificationSource(c.env, source.deviceId).catch(() => null))
      : null;
    try {
      await Promise.all(recipients.map(async recipient => {
        let allowDesktop = false;
        if (desktopSource !== null && isDesktopChatCategory(category)) {
          try {
            const stored = await c.env.PUSH_DEVICES.get(PUSH_NOTIFICATION_PREFERENCES_PREFIX + recipient.userId);
            const prefs = normalizePushNotificationPreferences(stored ? JSON.parse(stored) : null);
            allowDesktop = prefs[category] && !disabledNotificationPreference(prefs, desktopSource, record.type);
          } catch {
            // An unreadable preference must not enable a banner or block the Console.
            console.warn('[Notifications] Desktop preferences unavailable');
          }
        }
        if (desktopOnly && !allowDesktop) return;
        const eventBody = JSON.stringify(allowDesktop ? { ...record, desktopCategory: category, desktopOnly } : record);
        const stream = notificationEventStub(c.env, recipient.userId);
        const response = await stream?.fetch('https://notification-events.internal/attention', {
          method: 'POST',
          body: eventBody,
          signal: AbortSignal.timeout(
            5_000
          ) as unknown as import('@cloudflare/workers-types').AbortSignal,
        });
        if (!response?.ok) throw new Error('Notification stream unavailable');
      }));
      return c.json({ success: true });
    } catch {
      return c.json({ error: 'Notification stream unavailable' }, 503);
    }
  });

  app.post('/me/push/send', deps.requireAuth, async c => {
    try {
      const authenticatedUser = getAuthenticatedUser(c);
      const userId = authenticatedUser?.id;

      if (!userId) {
        return c.json({ success: false, error: 'Missing authentication data' }, 403);
      }
      const source = await verifiedManagedPushSource(c as Context);
      if (!source) {
        return c.json({ success: false, error: 'Assigned managed device required for push delivery' }, 403);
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
      }>().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).some(key => !['perDevicePayloads', 'encryptedAssets', 'recipientEmails'].includes(key)) ||
          !Array.isArray(body.perDevicePayloads) || !body.perDevicePayloads.length ||
          body.perDevicePayloads.length > 100 ||
          (body.recipientEmails !== undefined &&
            (!Array.isArray(body.recipientEmails) || body.recipientEmails.length > 50 ||
              body.recipientEmails.some(email => typeof email !== 'string' ||
                !NOTIFICATION_RECIPIENT_EMAIL_PATTERN.test(email.trim())))) ||
          (body.encryptedAssets !== undefined && !Array.isArray(body.encryptedAssets))) {
        return c.json({ success: false, error: 'Invalid push delivery request' }, 400);
      }
      const crossRecipient = normalizeNotificationRecipientEmails(body.recipientEmails)
        .some(email => email !== authenticatedUser?.email?.trim().toLowerCase());
      const assignedSource = crossRecipient
        ? await resolveVerifiedNotificationSource(c.env, source.deviceId)
        : undefined;
      const squadDelivery = crossRecipient && (!assignedSource || !!c.req.header('x-aglit-squad-proof'));
      if (squadDelivery) {
        const sessionId = body.perDevicePayloads[0]?.payload?.data?.sessionId;
        if (!body.perDevicePayloads.every(entry => entry?.payload?.data?.sessionId === sessionId &&
            entry.payload.type !== 'sign_in_requested' && !!entry.payload.data?.employeeId) ||
            !await permitsSquadDelivery(c, source, sessionId, normalizeNotificationRecipientEmails(body.recipientEmails))) {
          return c.json({ success: false, error: 'Authorized notification source required for cross-account delivery' }, 403);
        }
      }
      const payloadDeviceIds = new Set<string>();
      const domain = c.env.DOMAIN_NAME?.trim().toLowerCase() || 'aglit.ai';
      const allowedImageOrigins = new Set([
        new URL(c.req.url).origin,
        `https://console.${domain}`,
      ]);
      for (const entry of body.perDevicePayloads) {
        if (!entry || typeof entry.deviceId !== 'string' || !entry.deviceId.trim() ||
            Object.keys(entry).some(key => key !== 'deviceId' && key !== 'payload') ||
            payloadDeviceIds.has(entry.deviceId) ||
            !isPrivatePushEnvelope(entry.payload, source.deviceId, assignedSource?.employeeId, allowedImageOrigins)) {
          return c.json({ success: false, error: 'Encrypted recipient payload required' }, 400);
        }
        if (assignedSource && ['session_error', 'sign_in_requested'].includes(entry.payload.type) &&
            entry.payload.data && entry.payload.data.employeeId === undefined) {
          entry.payload.data.employeeId = assignedSource.employeeId;
        }
        payloadDeviceIds.add(entry.deviceId);
      }
      const verifiedDeviceId = source.deviceId;

      const recipientEmails = normalizeNotificationRecipientEmails(body.recipientEmails);
      const recipients = await deps.resolveAuthorizedNotificationRecipients(
        c.env,
        authenticatedUser ?? { id: userId },
        recipientEmails,
        verifiedDeviceId
          ? {
              deviceId: verifiedDeviceId,
              employeeId: assignedSource?.employeeId,
            }
          : undefined
      );
      if (recipientEmails.length > 0 && recipients.length === 0) {
        return c.json({ success: false, error: 'No authorized recipients resolved' }, 403);
      }
      // The signed request already carries the audience for authorization.
      // Keep email addresses out of the provider payload and audit records.
      for (const entry of body.perDevicePayloads) {
        if (entry.payload.data) {
          delete (entry.payload.data as Record<string, unknown>).allowedNotificationRecipientEmails;
        }
      }

      const authorizedDeviceEntries = await listActivePushDevices(
        env.PUSH_DEVICES,
        deps,
        recipients.map(recipient => recipient.userId)
      );
      const authorizedDeviceIds = new Set(authorizedDeviceEntries.map(entry => entry.device.deviceId));
      if ([...payloadDeviceIds].some(deviceId => !authorizedDeviceIds.has(deviceId))) {
        return c.json({ success: false, error: 'Recipient device is not authorized' }, 403);
      }
      const retiredHandoffDevices = new Set<string>();
      body.perDevicePayloads = body.perDevicePayloads.filter(({ deviceId, payload }) => {
        const eventId = payload.data?.eventId;
        const category = payload.data?.preferenceCategory;
        const retired = payload.type === 'task_updated' && (
          category === 'taskReassigned' || category === 'handoffFailures' || category === 'handoffSettled' ||
          (typeof eventId === 'string' && /^handoff:[a-f0-9]{64}$/.test(eventId))
        );
        if (retired) retiredHandoffDevices.add(deviceId);
        return !retired;
      });
      const retiredHandoffResults = Array.from(retiredHandoffDevices, deviceId => ({
        deviceId, success: true, suppressed: true, selected: false, reason: 'task_handoff_retired',
      }));
      if (!body.perDevicePayloads.length) {
        return c.json({ success: true, sent: 0, results: retiredHandoffResults });
      }
      // Only installations with ciphertext are delivery candidates. A stale or
      // unpaired registration must not win APNs selection over a paired phone.
      const deviceEntries = authorizedDeviceEntries.filter(({ device }) =>
        payloadDeviceIds.has(device.deviceId) && !retiredHandoffDevices.has(device.deviceId));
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
            Object.keys(asset).some(key => !['assetId', 'token', 'blob'].includes(key)) ||
            !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(asset.assetId) ||
            typeof asset.token !== 'string' ||
            !/^[A-Za-z0-9_-]{32}$/.test(asset.token) ||
            seenAssetIds.has(asset.assetId) ||
            !blob ||
            typeof blob !== 'object' ||
            Array.isArray(blob)
          ) {
            return c.json({ success: false, error: 'Invalid encrypted image' }, 400);
          }
          const image = blob as Record<string, unknown>;
          const imageAuth = image.authentication as Record<string, unknown> | undefined;
          if (
            image._aglitEncryptedBlob !== true ||
            !hasSignedPushCiphertext(image, source.deviceId, new Set([
              '_aglitEncryptedBlob', 'senderPublicKey', 'envelope',
              'authentication', 'mimeType', 'fileName', 'expiresAt',
            ]), PUSH_ENCRYPTED_ASSET_MAX_JSON_BYTES) ||
            !['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(image.mimeType as string) ||
            typeof image.fileName !== 'string' ||
            !image.fileName.trim() ||
            image.fileName === '.' || image.fileName === '..' ||
            new TextEncoder().encode(image.fileName).byteLength > 255 ||
            /[\x00-\x1f\x7f/\\]/.test(image.fileName) ||
            typeof image.expiresAt !== 'string' ||
            !Number.isFinite(Date.parse(image.expiresAt)) ||
            new Date(image.expiresAt).toISOString() !== image.expiresAt ||
            Date.parse(image.expiresAt) <= Date.now() ||
            Date.parse(image.expiresAt) > Date.now() + PUSH_ENCRYPTED_ASSET_TTL_SECONDS * 1000 + 60_000 ||
            new TextEncoder().encode(JSON.stringify(image)).byteLength >
              PUSH_ENCRYPTED_ASSET_MAX_JSON_BYTES
          ) {
            return c.json({ success: false, error: 'Invalid encrypted image' }, 400);
          }
          const referenced = body.perDevicePayloads?.find(entry => {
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
          const referencedAuth = (referenced?.payload.data?.encryptedPayload as
            | { authentication?: Record<string, unknown> }
            | undefined)?.authentication;
          if (!referenced || !imageAuth || !referencedAuth ||
              imageAuth.recipientAccountHash !== referencedAuth.recipientAccountHash ||
              imageAuth.recipientKeyFingerprint !== referencedAuth.recipientKeyFingerprint) {
            return c.json({ success: false, error: 'Unreferenced encrypted image' }, 400);
          }
          seenAssetIds.add(asset.assetId);
          assetsToStore.push({
            assetId: asset.assetId,
            token: asset.token,
            blob: { ...image, fileName: 'notification-image' },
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
      }> = retiredHandoffResults;
      let successCount = 0;
      const perDevicePayloadMap = new Map<string, PushNotificationPayload>();
      if (body.perDevicePayloads) {
        for (const entry of body.perDevicePayloads) {
          if (entry && typeof entry.deviceId === 'string' && entry.payload) {
            perDevicePayloadMap.set(entry.deviceId, entry.payload);
          }
        }
      }
      // A single signed source applies to every encrypted envelope. Resolve
      // its preference role once, after the audience and payload checks.
      const preferenceSource = assignedSource ?? await resolveVerifiedNotificationSource(c.env, verifiedDeviceId)
        .catch(() => undefined);
      const preferenceCache = new Map<string, Promise<PushNotificationPreferences>>();
      const getPreferences = (recipientUserId: string) => {
        let pending = preferenceCache.get(recipientUserId);
        if (!pending) {
          pending = env.PUSH_DEVICES.get(`${PUSH_NOTIFICATION_PREFERENCES_PREFIX}${recipientUserId}`)
            .then(stored => normalizePushNotificationPreferences(stored ? JSON.parse(stored) : null));
          preferenceCache.set(recipientUserId, pending);
        }
        return pending;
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
      // Delivery times belong in the audit. Writing the registration snapshot
      // after a send can undo a token refresh or restore a revoked device.
      const persistedLatestRecipients = new Map<string, Promise<void>>();
      const persistLatestNotificationOnce = async (
        recipientUserId: string,
        payload: PushNotificationPayload
      ) => {
        let pending = persistedLatestRecipients.get(recipientUserId);
        if (!pending) {
          pending = persistLatestNotification(recipientUserId, payload).catch(error => {
            console.warn('⚠️ [Push] Failed to persist latest notification audit record:', error);
          });
          persistedLatestRecipients.set(recipientUserId, pending);
        }
        await pending;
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
      const deliver = async ({ userId: recipientUserId, device }: PushDeviceEntry): Promise<typeof results[number]> => {
        const deviceId = device.deviceId;
        const deviceKey = `${deps.pushDevicePrefix}${recipientUserId}:${deviceId}`;

        const payloadForDevice = perDevicePayloadMap.get(deviceId) ?? body.payload;
        if (!payloadForDevice) {
          return {
            deviceId,
            success: false,
            selected: false,
            reason: 'missing_per_device_payload',
            error: 'No encrypted notification payload was supplied for this target',
          };
        }
        const preferences = await getPreferences(recipientUserId);
        const preferenceCategory = resolvePushPreferenceCategory(payloadForDevice);
        // Team roles enrich preferences; personal computers can host multiple
        // local agents without a team assignment. Recipient authorization above
        // still validates any cross-account agent assignment.
        const disabled =
          disabledNotificationPreference(preferences, preferenceSource, payloadForDevice.type) ??
          (!preferences[preferenceCategory] ? preferenceCategory : undefined);
        if (disabled) {
          const reason = `preference_disabled:${disabled}`;
          const suppressed = {
            deviceId,
            success: true,
            suppressed: true,
            selected: false,
            reason,
          };
          logDeliveryAudit(recipientUserId, device, payloadForDevice, 'suppressed', reason);
          return suppressed;
        }

        if (device.platform === 'ios' && device.service === 'apns') {
          const deliveryDecision = apnsDeliveryDecisions.get(deviceId);
          if (!deliveryDecision?.selected) {
            const suppressed = {
              deviceId,
              success: true,
              suppressed: true,
              selected: false,
              reason: 'duplicate_installation',
              selectedDeviceId: deliveryDecision?.selectedDeviceId,
              identitySources: deliveryDecision?.identitySources,
            };
            logDeliveryAudit(
              recipientUserId,
              device,
              payloadForDevice,
              'suppressed',
              'duplicate_installation',
              deliveryDecision
            );
            return suppressed;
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
            return {
              deviceId,
              success: false,
              error: 'APNs not configured on server',
            };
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
            await persistLatestNotificationOnce(recipientUserId, payloadForDevice);
          } else {
            if (shouldExpireAPNsDevice(result)) {
              device.status = 'expired';
              await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
            }
          }
          return result.success ? { deviceId, success: true } : { deviceId, success: false, error: result.error };
        }

        if (device.platform === 'android' && device.service === 'fcm') {
          if (!hasFcmConfig) {
            return {
              deviceId,
              success: false,
              error: 'FCM not configured on server',
            };
          }

          const result = await deps.sendFcmNotification(c.env, device.pushToken, payloadForDevice);
          if (result.success) {
            await persistLatestNotificationOnce(recipientUserId, payloadForDevice);
          } else {
            if (result.statusCode === 404) {
              device.status = 'expired';
              await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
            }
          }
          return result.success ? { deviceId, success: true } : { deviceId, success: false, error: result.error };
        }

        if (device.platform === 'web' && device.service === 'webpush') {
          if (!hasWebPushConfig) {
            return {
              deviceId,
              success: false,
              error: 'Web Push not configured on server',
            };
          }

          await persistLatestNotificationOnce(recipientUserId, payloadForDevice);

          const result = await deps.sendWebPushNotification(
            c.env,
            device.pushToken,
            payloadForDevice,
            device.webPushKeys ?? null
          );
          if (!result.success && (result.statusCode === 404 || result.statusCode === 410)) {
            device.status = 'expired';
            await env.PUSH_DEVICES.put(deviceKey, JSON.stringify(device));
          }

          return result.success ? { deviceId, success: true } : { deviceId, success: false, error: result.error };
        }
        return { deviceId, success: false, error: 'Unsupported notification service' };
      };

      // One slow gateway must not delay starting delivery to the other
      // installations. Keep the audit in request order and never resend.
      for (let offset = 0; offset < deviceEntries.length; offset += 4) {
        const batch = deviceEntries.slice(offset, offset + 4);
        const attempts = await Promise.allSettled(batch.map(deliver));
        attempts.forEach((attempt, index) => {
          if (attempt.status === 'rejected') {
            console.warn('[Push] Device delivery could not be confirmed', batch[index].device.service);
            results.push({ deviceId: batch[index].device.deviceId, success: false, error: 'Delivery could not be confirmed' });
          } else {
            if (attempt.value.success && !attempt.value.suppressed) successCount += 1;
            results.push(attempt.value);
          }
        });
      }

      await Promise.all(
        recipients.map(async recipient => {
          const recipientEntries = deviceEntries.filter(entry => entry.userId === recipient.userId);
          if (retiredHandoffDevices.size && !recipientEntries.some(({ device }) => perDevicePayloadMap.has(device.deviceId))) {
            return;
          }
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
          const firstDeviceId = recipientEntries.find(({ device }) => perDevicePayloadMap.has(device.deviceId))?.device.deviceId;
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
