import { promises as fs } from 'node:fs';
import path from 'node:path';
import { resolveSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { parseSessionAssetReference } from '@aglit-ai/types';
import sharp from 'sharp';

import { PathManager } from '../../utils/path-manager';
import { FileStorageManager } from '../core/file-storage-manager';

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

const presentationNamespace = 'notification-presentations';
const initialization = new WeakMap<FileStorageManager, Promise<void>>();

/** Import bounded legacy logs once at service startup, never rescan them per row. */
export function initializeNotificationPresentations(storage: FileStorageManager): Promise<void> {
  const pending = initialization.get(storage);
  if (pending) return pending;
  const ready = (async () => {
    if (await storage.get(presentationNamespace, 'legacy-import-v1')) return;
    const filePath = path.join(PathManager.getHelperLogDirectory(), 'notification-delivery.jsonl');
    // Older file first; the latest delivery wins. Existing SQL records are authoritative.
    const legacy = new Map<string, JournalEntry>();
    for (const candidate of [filePath + '.1', filePath]) {
      for (const [key, row] of await readJournal(candidate)) legacy.set(key, row);
    }
    for (const [key, row] of legacy) {
      await storage.putIfAbsent(presentationNamespace, key, row);
    }
    await storage.put(presentationNamespace, 'legacy-import-v1', true);
    cache.clear();
  })();
  initialization.set(storage, ready);
  void ready.catch(() => {
    if (initialization.get(storage) === ready) initialization.delete(storage);
  });
  return ready;
}

/** The diagnostic journal is no longer the source of notification contents. */
export async function persistNotificationPresentation(
  storage: FileStorageManager,
  record: {
    mode: string;
    timestamp: string;
    recipients: string[];
    presentation?: NotificationTarget & Presentation;
  }
): Promise<void> {
  const presentation = record.presentation;
  const timestamp = Date.parse(record.timestamp);
  if (record.mode !== 'relay' || !presentation || !Number.isFinite(timestamp) ||
      !record.recipients.length || !record.recipients.every(email => email.includes('@'))) return;
  await initializeNotificationPresentations(storage);
  const imageAssetUri = notificationProofAssetUri(presentation.imageAssetUri, presentation);
  await storage.put<JournalEntry>(presentationNamespace, keyOf(presentation), {
    recipients: record.recipients,
    timestamp,
    details: {
      title: presentation.title,
      body: presentation.body,
      ...(imageAssetUri ? { imageAssetUri } : {}),
    },
  });
}

export async function findNotificationPresentation(
  target: NotificationTarget,
  authorize: (recipientEmails: readonly string[]) => Promise<boolean>,
  storage: FileStorageManager
): Promise<(Presentation & { thumbnailJpeg?: string }) | null> {
  await initializeNotificationPresentations(storage);
  // Composite namespace/key primary-key lookup in the shared SQLite worker.
  const row = await storage.get<JournalEntry>(presentationNamespace, keyOf(target));
  if (!row || Date.now() - row.timestamp > retentionMs || !await authorize(row.recipients)) return null;
  if (!row.details.imageAssetUri) return row.details;
  const thumbnailJpeg = await notificationThumbnail(storage, target, row.details.imageAssetUri)
    .catch(() => undefined);
  return thumbnailJpeg ? { ...row.details, thumbnailJpeg } : row.details;
}

// Only the stored attachment on an authorized event can select a thumbnail.
// Never follow arbitrary URLs, live captures, host-file aliases or symlinks.
async function notificationThumbnail(storage: FileStorageManager, target: NotificationTarget, uri: string) {
  const asset = parseSessionAssetReference(uri);
  if (asset.employeeId !== target.employeeId || asset.sessionId !== target.sessionId ||
      !['proofs', 'native-control', 'file-previews', 'approval-notifications', 'todo-notifications'].includes(asset.assetPath[0]) ||
      !asset.assetPath.every(part => /^[\w-][\w.-]*$/.test(part))) return;
  const root = resolveSessionPath(storage, target);
  const file = path.join(root, ...asset.assetPath);
  if (!/\.(?:png|jpe?g|webp|gif|avif)$/i.test(file) || await fs.realpath(file) !== file ||
      await fs.realpath(root) !== root) return;
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 12 * 1024 * 1024) return;
  const handle = await fs.open(file, 'r');
  try {
    const opened = await handle.stat();
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size) return;
    const bytes = Buffer.alloc(stat.size);
    if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) return;
    const input = sharp(bytes, { limitInputPixels: 24_000_000 });
    if (!['png', 'jpeg', 'webp', 'gif', 'heif'].includes((await input.metadata()).format ?? '')) return;
    const jpeg = await input.rotate().resize(480, 320, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 72 }).timeout({ seconds: 2 }).toBuffer();
    if (jpeg.length <= 72 * 1024) return jpeg.toString('base64');
  } finally {
    await handle.close();
  }
}
