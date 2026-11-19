import { promises as fs } from 'node:fs';
import path from 'node:path';

import { PathManager } from '../../utils/path-manager';

type NotificationTarget = { deviceId: string; employeeId: string; sessionId: string; eventId: string };
type Presentation = { title: string; body: string; imageAssetUri?: string };
type JournalEntry = { recipients: string[]; details: Presentation; timestamp: number };
const maxFileSize = 2 * 1024 * 1024;
const retentionMs = 30 * 24 * 60 * 60 * 1000;

export function notificationProofAssetUri(
  value: unknown,
  scope: Pick<NotificationTarget, 'employeeId' | 'sessionId'>
): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return;
  try {
    const asset = new URL(value, 'https://session.invalid');
    const pathname = asset.pathname.replace(/^\/(?:remote-access\/)?api\/session-assets\//, '/session-assets/');
    const prefix = `/session-assets/${encodeURIComponent(scope.employeeId)}/${encodeURIComponent(scope.sessionId)}/`;
    if (pathname.startsWith(prefix) && pathname.length > prefix.length) return pathname;
  } catch {
    // Only original session assets can be reloaded through the authorized proof route.
  }
}

const keyOf = ({ deviceId, employeeId, sessionId, eventId }: NotificationTarget) =>
  JSON.stringify([deviceId, employeeId, sessionId, eventId]);

const cache = new Map<string, {
  stamp: string;
  records: Promise<Map<string, JournalEntry>>;
}>();

async function readJournal(filePath: string): Promise<Map<string, JournalEntry>> {
  const file = await fs.open(filePath, 'r').catch(() => null);
  if (!file) return new Map();
  try {
    const { size, mtimeMs, ino } = await file.stat();
    if (size <= 0 || size > maxFileSize) return new Map();
    const stamp = `${ino}:${size}:${mtimeMs}`;
    const cached = cache.get(filePath);
    if (cached?.stamp === stamp) return await cached.records;
    const records = (async () => {
      const buffer = Buffer.alloc(size);
      const { bytesRead } = await file.read(buffer, 0, size, 0);
      const entries = new Map<string, JournalEntry>();
      for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
        try {
          const row = JSON.parse(line);
          const p = row?.presentation;
          const timestamp = Date.parse(row?.timestamp);
          if (!p?.deviceId || !p?.employeeId || !p?.sessionId || !p?.eventId ||
              !Number.isFinite(timestamp) || Date.now() - timestamp > retentionMs ||
              row.mode !== 'relay' || !Array.isArray(row.recipients) || !row.recipients.length ||
              !row.recipients.every((email: unknown) => typeof email === 'string' && email.includes('@')) ||
              typeof row.content?.title !== 'string' || typeof row.content?.body !== 'string') continue;
          const imageAssetUri = notificationProofAssetUri(p.imageAssetUri, p);
          entries.set(keyOf(p), {
            recipients: row.recipients,
            timestamp,
            details: {
              title: typeof p.title === 'string' ? p.title : row.content.title,
              body: typeof p.body === 'string' ? p.body : row.content.body,
              ...(imageAssetUri ? { imageAssetUri } : {}),
            },
          });
        } catch {
          // Skip partial lines from an in-flight append and malformed legacy rows.
        }
      }
      return entries;
    })();
    cache.set(filePath, { stamp, records });
    try {
      return await records;
    } catch (error) {
      if (cache.get(filePath)?.records === records) cache.delete(filePath);
      throw error;
    }
  } finally {
    await file.close();
  }
}

export async function findNotificationPresentation(
  target: NotificationTarget,
  authorize: (recipientEmails: readonly string[]) => boolean
): Promise<Presentation | null> {
  const filePath = path.join(PathManager.getHelperLogDirectory(), 'notification-delivery.jsonl');
  const key = keyOf(target);
  for (const candidate of [filePath, filePath + '.1']) {
    const row = (await readJournal(candidate)).get(key);
    if (row) return Date.now() - row.timestamp <= retentionMs && authorize(row.recipients) ? row.details : null;
  }
  return null;
}
