import { ClassicLevel } from 'classic-level';
import { promises as fs } from 'fs';
import type { Dirent } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from '../../../../../../utils/path-manager';

export type NewOutlookMessage = {
  id?: string;
  subject?: string;
  sender?: string;
  received?: string;
  unread?: boolean;
  body?: string;
  to?: string[];
  cc?: string[];
};

const NEW_OUTLOOK_LEVELDB_DIR = path.join(
  process.env.LOCALAPPDATA || '',
  'Microsoft',
  'Olk',
  'EBWebView',
  'Default',
  'IndexedDB',
  'https_outlook.office.com_0.indexeddb.leveldb'
);

const MAX_JSON_SCAN_BYTES = 2 * 1024 * 1024;
const MAX_OBJECT_DEPTH = 6;

export async function hasNewOutlookIndexedDb(): Promise<boolean> {
  if (!process.env.LOCALAPPDATA) {
    return false;
  }
  try {
    const stat = await fs.stat(NEW_OUTLOOK_LEVELDB_DIR);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export async function listNewOutlookMessages(limit = 10): Promise<NewOutlookMessage[]> {
  const candidates = await scanNewOutlookStore(limit);
  return candidates.slice(0, limit);
}

export async function readNewOutlookMessage(messageId: string): Promise<NewOutlookMessage | null> {
  if (!messageId) {
    return null;
  }
  const candidates = await scanNewOutlookStore(200);
  return candidates.find(msg => msg.id === messageId) ?? null;
}

async function scanNewOutlookStore(limit: number): Promise<NewOutlookMessage[]> {
  const available = await hasNewOutlookIndexedDb();
  if (!available) {
    return [];
  }

  const tempDir = await copyLevelDbToTemp(NEW_OUTLOOK_LEVELDB_DIR);
  const messages: NewOutlookMessage[] = [];
  const seen = new Set<string>();

  try {
    const db = new ClassicLevel(tempDir, {
      keyEncoding: 'buffer',
      valueEncoding: 'buffer',
      createIfMissing: false,
      readOnly: true,
    });

    await db.open();
    try {
      for await (const [, value] of db.iterator()) {
        if (!Buffer.isBuffer(value)) {
          continue;
        }
        const candidates = extractJsonCandidates(value);
        for (const candidate of candidates) {
          collectMessages(candidate, messages, seen, limit);
          if (messages.length >= limit) {
            break;
          }
        }
        if (messages.length >= limit) {
          break;
        }
      }
    } finally {
      await db.close();
    }
  } catch {
    return [];
  } finally {
    await cleanupTempDir(tempDir);
  }

  return messages;
}

async function copyLevelDbToTemp(sourceDir: string): Promise<string> {
  const userData = PathManager.getUserDataPath();
  const tempRoot = path.join(userData || os.tmpdir(), 'tmp', 'new-outlook');
  await fs.mkdir(tempRoot, { recursive: true });
  const tempDir = await fs.mkdtemp(path.join(tempRoot, 'leveldb-'));
  await copyDirectoryBestEffort(sourceDir, tempDir);
  try {
    await fs.unlink(path.join(tempDir, 'LOCK'));
  } catch {
    // ignore lock removal
  }
  return tempDir;
}

async function cleanupTempDir(tempDir: string): Promise<void> {
  try {
    await fs.rm(tempDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
}

async function copyDirectoryBestEffort(sourceDir: string, targetDir: string): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  let entries: Dirent[];
  try {
    entries = await fs.readdir(sourceDir, { withFileTypes: true });
  } catch {
    return;
  }

  await Promise.all(
    entries.map(async entry => {
      const source = path.join(sourceDir, entry.name);
      const target = path.join(targetDir, entry.name);
      if (entry.isDirectory()) {
        await copyDirectoryBestEffort(source, target);
        return;
      }
      if (!entry.isFile()) {
        return;
      }
      try {
        await fs.copyFile(source, target);
      } catch {
        // ignore locked or transient files
      }
    })
  );
}

function extractJsonCandidates(value: Buffer): unknown[] {
  const text = value.length > MAX_JSON_SCAN_BYTES ? value.subarray(0, MAX_JSON_SCAN_BYTES) : value;
  const asText = text.toString('utf8');
  const candidates: unknown[] = [];

  const trimmed = asText.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = safeJsonParse(trimmed);
    if (parsed !== null) {
      candidates.push(parsed);
    }
  }

  if (candidates.length === 0) {
    const firstBrace = asText.indexOf('{');
    const lastBrace = asText.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      const fragment = asText.slice(firstBrace, lastBrace + 1);
      const parsed = safeJsonParse(fragment);
      if (parsed !== null) {
        candidates.push(parsed);
      }
    }
  }

  return candidates;
}

function safeJsonParse(input: string): unknown | null {
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
}

function collectMessages(
  payload: unknown,
  out: NewOutlookMessage[],
  seen: Set<string>,
  limit: number
): void {
  const stack: Array<{ value: unknown; depth: number }> = [{ value: payload, depth: 0 }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    const { value, depth } = current;
    if (depth > MAX_OBJECT_DEPTH || value == null) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        stack.push({ value: item, depth: depth + 1 });
      }
      continue;
    }
    if (typeof value === 'object') {
      const message = normalizeMessage(value as Record<string, any>);
      if (message) {
        const key = message.id || `${message.subject || ''}|${message.sender || ''}|${message.received || ''}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(message);
          if (out.length >= limit) {
            return;
          }
        }
      }
      for (const child of Object.values(value as Record<string, any>)) {
        stack.push({ value: child, depth: depth + 1 });
      }
    }
  }
}

function normalizeMessage(obj: Record<string, any>): NewOutlookMessage | null {
  const itemClass = String(obj.itemClass || obj.messageClass || obj.itemType || '');
  const subject = obj.subject ?? obj.Subject ?? obj.topic ?? obj.Topic;
  const hasSubject = typeof subject === 'string' && subject.trim().length > 0;
  const hasMessageClass = itemClass.toUpperCase().includes('IPM');

  if (!hasSubject && !hasMessageClass) {
    return null;
  }

  const sender = formatEmail(obj.from ?? obj.sender ?? obj.senderEmailAddress ?? obj.Sender);
  const to = extractRecipientList(obj.toRecipients ?? obj.ToRecipients ?? obj.to);
  const cc = extractRecipientList(obj.ccRecipients ?? obj.CcRecipients ?? obj.cc);
  const received =
    obj.receivedDateTime ??
    obj.ReceivedDateTime ??
    obj.received ??
    obj.ReceivedTime ??
    obj.sentDateTime ??
    obj.SentOn;
  const body = extractBody(obj.body ?? obj.Body ?? obj.bodyPreview ?? obj.preview ?? obj.snippet);
  const isRead = obj.isRead ?? obj.IsRead;
  const unread = typeof isRead === 'boolean' ? !isRead : obj.unread ?? obj.Unread;
  const id = obj.id ?? obj.Id ?? obj.itemId ?? obj.ItemId ?? obj.messageId ?? obj.MessageId ?? obj.entryId ?? obj.EntryId;

  if (!hasSubject && !sender && (!to || to.length === 0)) {
    return null;
  }

  return {
    id: typeof id === 'string' ? id : undefined,
    subject: hasSubject ? String(subject) : undefined,
    sender,
    received: typeof received === 'string' || received instanceof Date ? String(received) : undefined,
    body,
    unread: typeof unread === 'boolean' ? unread : undefined,
    to,
    cc,
  };
}

function extractRecipientList(value: unknown): string[] | undefined {
  if (!value) {
    return undefined;
  }
  if (Array.isArray(value)) {
    const recipients = value
      .map(item => formatEmail(item))
      .filter((recipient): recipient is string => Boolean(recipient));
    return recipients.length > 0 ? recipients : undefined;
  }
  const single = formatEmail(value);
  return single ? [single] : undefined;
}

function formatEmail(value: any): string | undefined {
  if (!value) {
    return undefined;
  }
  if (typeof value === 'string') {
    return value;
  }
  const email = value.emailAddress ?? value.EmailAddress ?? value.address ?? value.Address;
  if (email && typeof email === 'string') {
    const name = value.name ?? value.Name ?? value.displayName ?? value.DisplayName;
    if (name && typeof name === 'string' && name.trim()) {
      return `${name} <${email}>`;
    }
    return email;
  }
  if (typeof value === 'object') {
    const address = value.address ?? value.Address;
    const name = value.name ?? value.Name ?? value.displayName ?? value.DisplayName;
    if (address && typeof address === 'string') {
      return name && typeof name === 'string' ? `${name} <${address}>` : address;
    }
  }
  return undefined;
}

function extractBody(value: unknown): string | undefined {
  if (!value) {
    return undefined;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'object') {
    const content = (value as Record<string, any>).content ?? (value as Record<string, any>).Content;
    if (typeof content === 'string') {
      return content;
    }
  }
  return undefined;
}
