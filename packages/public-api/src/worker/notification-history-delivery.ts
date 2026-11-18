import type { KVNamespace } from '@cloudflare/workers-types';
import type { PushNotificationAuditRecord } from '@aglit-ai/types';
import { notificationEventStub, NOTIFICATION_AUDIT_PREFIX, NOTIFICATION_AUDIT_FALLBACK_PREFIX, type NotificationEventEnv } from './notification-event-state';

/** Shared post-delivery persistence. Never retries an already sent notification. */
export async function persistNotificationAuditRecord(
  env: NotificationEventEnv & { PUSH_DEVICES?: KVNamespace },
  recipientUserId: string,
  record: PushNotificationAuditRecord
): Promise<void> {
  const stream = notificationEventStub(env, recipientUserId);
  if (stream) {
    try {
      const response = await stream.fetch('https://notification-events.internal/events', {
        method: 'POST', body: JSON.stringify(record),
        signal: AbortSignal.timeout(5_000) as unknown as import('@cloudflare/workers-types').AbortSignal,
      });
      if (!response.ok) throw new Error(`Notification history publish failed (${response.status})`);
      return;
    } catch (error) { console.warn('[Notifications] History publish failed', error); }
  }
  const kv = env.PUSH_DEVICES;
  if (!kv) throw new Error('Notification history storage unavailable');
  const prefix = `${NOTIFICATION_AUDIT_PREFIX}${recipientUserId}:`;
  const reverseTimestamp = String(Number.MAX_SAFE_INTEGER - Date.parse(record.createdAt)).padStart(16, '0');
  await kv.put(`${prefix}${reverseTimestamp}:${record.id}`, JSON.stringify(record), { expirationTtl: 30 * 86400 });
  if (stream) await kv.put(`${NOTIFICATION_AUDIT_FALLBACK_PREFIX}${recipientUserId}`, record.id, { expirationTtl: 30 * 86400 });
  const listed = await kv.list({ prefix, limit: 125 });
  await Promise.all(listed.keys.slice(100).map(entry => kv.delete(entry.name)));
}
