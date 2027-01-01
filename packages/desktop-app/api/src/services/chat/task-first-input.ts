import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { MessageAuthor } from '@aglit-ai/types/generated/runtime-api-types';
import type { ProcessedAttachment } from '../tool/first-party-providers/system/tools/chat-tool-base';
import { PathManager } from '../../utils/path-manager';

type Entry = { id: string; message: string; author: MessageAuthor; attachments: ProcessedAttachment[] };

// Serialize admission and the synchronous timeline append across tool hosts.
// Never hold this lock while waiting for a model or a network response.
interface InboxDatabase {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...values: string[]): Record<string, unknown> | undefined;
    all(...values: string[]): Record<string, unknown>[];
    run(...values: string[]): void;
  };
  close(): void;
}

// Register a candidate before touching its timeline. If the process exits after
// append but before COMMIT, a later host can reconcile the previous session.
function serialized<T>(operation: (db: InboxDatabase, root: string) => T,
  candidate?: [string, string, string]): T {
  const root = path.join(PathManager.getUserDataPath(), 'task-first-input');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (file: string) => InboxDatabase };
  const db = new DatabaseSync(path.join(root, 'messages.sqlite'));
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS inputs (
        seq INTEGER PRIMARY KEY, task TEXT, employee TEXT, id TEXT, digest TEXT, body TEXT,
        UNIQUE(task,employee,id)
      );
      CREATE TABLE IF NOT EXISTS opened (task TEXT, employee TEXT, session TEXT, PRIMARY KEY(task,employee));
      CREATE TABLE IF NOT EXISTS candidates (task TEXT, employee TEXT, session TEXT,
        PRIMARY KEY(task,employee,session))`);
    if (candidate) db.prepare(
      'INSERT OR IGNORE INTO candidates SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM opened WHERE task=? AND employee=?)'
    ).run(...candidate, candidate[0], candidate[1]);
    db.exec('BEGIN IMMEDIATE');
    const result = operation(db, root);
    db.exec('COMMIT');
    return result;
  } finally {
    db.close();
  }
}

function openingSession(db: InboxDatabase, task: string, employee: string, started: (session?: string) => boolean) {
  const opened = db.prepare('SELECT session FROM opened WHERE task=? AND employee=?').get(task, employee);
  if (opened) return opened.session;
  for (const row of db.prepare('SELECT session FROM candidates WHERE task=? AND employee=?').all(task, employee)) {
    const session = String(row.session);
    if (started(session)) {
      db.prepare('INSERT INTO opened VALUES(?,?,?)').run(task, employee, session);
      db.prepare('DELETE FROM candidates WHERE task=? AND employee=?').run(task, employee);
      return session;
    }
  }
}

export function saveFirstInput(task: string, employee: string, entry: Entry, started: (session?: string) => boolean) {
  const digest = createHash('sha256').update(JSON.stringify([
    entry.message, entry.author.kind, entry.author.id,
    entry.attachments.map(a => [a.label, a.mimeType, a.textContent, a.base64]),
  ])).digest('hex');
  return serialized((db, root) => {
    const existing = db.prepare('SELECT digest FROM inputs WHERE task=? AND employee=? AND id=?')
      .get(task, employee, entry.id);
    if (existing) {
      if (existing.digest !== digest) throw new Error('Message ID already used for different input.');
      return true;
    }
    if (openingSession(db, task, employee, started) || started())
      return false;
    const attachments = entry.attachments.map(({ base64, ...attachment }) => {
      const extension = path.extname(attachment.resolvedPath);
      const file = path.join(root, randomUUID() + (/^\.[a-z0-9]{1,12}$/i.test(extension) ? extension : ''));
      fs.writeFileSync(file, base64 !== undefined ? Buffer.from(base64, 'base64') : attachment.textContent ?? '',
        { flag: 'wx', mode: 0o600, flush: true });
      return { ...attachment, resolvedPath: file, originalPath: file };
    });
    db.prepare('INSERT INTO inputs(task,employee,id,digest,body) VALUES(?,?,?,?,?)')
      .run(task, employee, entry.id, digest, JSON.stringify({ ...entry, attachments }));
    return true;
  });
}

export function appendFirstInput<T>(task: string | undefined, employee: string, session: string,
  started: (session?: string) => boolean, append: (entries: Entry[]) => T): T {
  if (!task) return append([]);
  return serialized(db => {
    if (started()) throw new Error('Task chat already started.');
    const opened = openingSession(db, task, employee, started);
    if (opened === session) throw new Error('Task opening input already saved.');
    const entries = opened ? [] : db.prepare(
      'SELECT body FROM inputs WHERE task=? AND employee=? ORDER BY seq'
    ).all(task, employee).map(row => JSON.parse(String(row.body)) as Entry);
    const result = append(entries);
    db.prepare('INSERT OR IGNORE INTO opened VALUES(?,?,?)').run(task, employee, session);
    db.prepare('DELETE FROM candidates WHERE task=? AND employee=?').run(task, employee);
    return result;
  }, [task, employee, session]);
}
