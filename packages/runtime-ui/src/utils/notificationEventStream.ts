import type { PushNotificationAuditRecord } from '@aglit-ai/types';

/** Read SSE frames across arbitrary network chunk boundaries. Never fetch audit history. */
export async function readNotificationEvents(
  response: Response,
  onEvent: (record: PushNotificationAuditRecord) => void,
  onInvitations?: () => void,
  onDevices?: (revision: number) => void
): Promise<void> {
  if (
    !response.ok ||
    !response.headers.get('content-type')?.includes('text/event-stream') ||
    !response.body
  ) {
    throw new Error(`Notification stream unavailable (${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      // Bound memory if an upstream proxy returns malformed/unframed output.
      if (buffer.length > 2 * 1024 * 1024) throw new Error('Notification stream frame too large');
      let match: RegExpExecArray | null;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const frame = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const lines = frame.split(/\r?\n/);
        if (lines.includes('event: invitations_ready') || lines.includes('event: invitations_changed')) {
          onInvitations?.();
          continue;
        }
        if (lines.includes('event: devices_ready') || lines.includes('event: devices_changed')) {
          try {
            const revision = JSON.parse(lines.filter(line => line.startsWith('data:'))
              .map(line => line.slice(5)).join('\n'))?.revision;
            if (Number.isSafeInteger(revision)) onDevices?.(revision);
          } catch { /* Malformed notice: keep the cached device list. */ }
          continue;
        }
        if (!lines.includes('event: notification')) continue;
        const data = lines
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).replace(/^ /, ''))
          .join('\n');
        const record = JSON.parse(data) as PushNotificationAuditRecord;
        if (typeof record.id === 'string' && typeof record.createdAt === 'string') onEvent(record);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
