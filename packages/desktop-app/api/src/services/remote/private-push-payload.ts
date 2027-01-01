import { buildNativeChatSessionLink, readChatSessionTarget, type PushNotificationPayload } from '@aglit-ai/types';

// Push infrastructure needs routing metadata, never task names, arguments, proof
// URLs or message text. Rebuild this envelope rather than spreading caller data.
const ROUTING_IDS = ['employeeId', 'sessionId', 'deviceId', 'id', 'taskId', 'eventId'] as const;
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
    // Preference keys use camelCase. The relay validates them against the account settings.
    const pattern = key === 'preferenceCategory' ? /^[a-z][a-zA-Z]{0,39}$/ : /^[a-z_]{1,40}$/;
    if (typeof value === 'string' && pattern.test(value)) data[key] = value;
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
  const chat = readChatSessionTarget(data);
  if (chat) data.deepLink = buildNativeChatSessionLink(chat);
  return {
    outer: {
      type: payload.type,
      title: 'Aglit AI',
      // Construction-only envelope: native delivery must add endpoint-signed
      // recipient ciphertext before forwarding. Keep the APNs fallback generic
      // so iOS can show a useful alert if its service extension cannot run.
      body: 'Open Aglit to view this notification.',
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
