import type { PushNotificationPayload } from '@aglit-ai/types';

// Push infrastructure needs routing metadata, never task names, arguments, proof
// URLs or message text. Rebuild this envelope rather than spreading caller data.
const ROUTING_IDS = ['agentId', 'sessionId', 'deviceId', 'id', 'taskId', 'eventId'] as const;
const ROUTING_KINDS = ['attentionKind', 'preferenceCategory'] as const;
const IDENTIFIER = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

export function preparePrivatePushPayload(
  payload: PushNotificationPayload,
  sensitive?: Record<string, unknown>
): { outer: PushNotificationPayload; sensitive: Record<string, unknown> } {
  const original = payload.data ?? {};
  const data: Record<string, unknown> = {};
  for (const key of ROUTING_IDS) {
    const value = original[key];
    if (typeof value === 'string' && IDENTIFIER.test(value)) data[key] = value;
  }
  for (const key of ROUTING_KINDS) {
    const value = original[key];
    if (typeof value === 'string' && /^[a-z_]{1,40}$/.test(value)) data[key] = value;
  }
  if (typeof original.createdAt === 'string' && Number.isFinite(Date.parse(original.createdAt))) {
    data.createdAt = new Date(original.createdAt).toISOString();
  }
  // This is an authorization audience, not a presentation field. Keep it intact
  // so removing private content cannot broaden notification recipients.
  if (Array.isArray(original.allowedNotificationRecipientEmails)) {
    data.allowedNotificationRecipientEmails = original.allowedNotificationRecipientEmails.filter(
      (value): value is string =>
        typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
    );
  }
  if (typeof data.deviceId === 'string' && typeof data.sessionId === 'string') {
    data.deepLink = `aglit-ai://employees/${encodeURIComponent(data.deviceId)}/chats/${encodeURIComponent(data.sessionId)}`;
  }
  return {
    outer: {
      type: payload.type,
      title: 'Aglit AI',
      // A minimal alert invokes the native decryption extension. Useful text is
      // inside ciphertext; do not ship a generic instruction as user content.
      body: ' ',
      actionable: false,
      autoDismiss: payload.autoDismiss,
      data,
    },
    sensitive: {
      ...original,
      type: payload.type,
      title: payload.title,
      body: payload.body,
      ...(payload.imageUrl ? { imageUrl: payload.imageUrl } : {}),
      ...(payload.category ? { category: payload.category } : {}),
      actionable: payload.actionable,
      ...sensitive,
    },
  };
}

/** Relay-provided push keys are not verified device identities. Every platform
 * receives only a wakeup; private details and approvals load in the verified app. */
export function createPrivatePushDeliveries(
  payload: PushNotificationPayload,
  devices: readonly { deviceId: string; status: string }[]
): Array<{ deviceId: string; payload: PushNotificationPayload }> {
  const { outer } = preparePrivatePushPayload(payload);
  return devices
    .filter((device) => device.status === 'active')
    .map((device) => ({ deviceId: device.deviceId, payload: outer }));
}
