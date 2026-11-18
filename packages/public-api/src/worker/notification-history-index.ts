import type { SqlStorage } from '@cloudflare/workers-types';
import type { PushNotificationAuditRecord } from '@aglit-ai/types';

export type NotificationHistoryScope = 'participants' | 'all';
export type NotificationHistoryPage = {
  notifications: PushNotificationAuditRecord[];
  nextCursor: string | null;
};

export function parseNotificationHistoryCursor(value: string | null): [string, string] | null {
  if (!value) return null;
  if (value.length > 256) throw new Error('Invalid notification cursor');
  const separator = value.indexOf('|');
  const time = value.slice(0, separator);
  const id = value.slice(separator + 1);
  if (separator < 0 || !Number.isFinite(Date.parse(time)) || !id || /[\u0000-\u001f]/.test(id))
    throw new Error('Invalid notification cursor');
  return [time, id];
}

/** One authenticated recipient per Durable Object. No caller-supplied user scope. */
export class NotificationHistoryIndex {
  constructor(private readonly sql: SqlStorage) {
    sql.exec(`CREATE TABLE IF NOT EXISTS notification_history (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      participant INTEGER NOT NULL,
      record_json TEXT NOT NULL
    )`);
    sql.exec('CREATE INDEX IF NOT EXISTS notification_history_time ON notification_history(created_at DESC, id DESC)');
    sql.exec('CREATE INDEX IF NOT EXISTS notification_history_participant_time ON notification_history(participant, created_at DESC, id DESC)');
  }

  record(record: PushNotificationAuditRecord): void {
    const time = Date.parse(record.createdAt);
    if (!record.id || !Number.isFinite(time)) return;
    // Canonical ISO timestamps make the indexed ordering deterministic.
    const canonical = { ...record, createdAt: new Date(time).toISOString() };
    this.sql.exec(
      'INSERT INTO notification_history (id, created_at, participant, record_json) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING',
      canonical.id, canonical.createdAt, canonical.attention ? 1 : 0, JSON.stringify(canonical)
    );
  }

  list(limit: number, scope: NotificationHistoryScope, before: string | null): NotificationHistoryPage {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !['participants', 'all'].includes(scope))
      throw new Error('Invalid notification query');
    const cursor = parseNotificationHistoryCursor(before);
    const where: string[] = [];
    const bindings: (string | number)[] = [];
    if (scope === 'participants') where.push('participant = 1');
    if (cursor) {
      where.push('(created_at, id) < (?, ?)');
      bindings.push(cursor[0], cursor[1]);
    }
    const rows = this.sql.exec<{ id: string; created_at: string; record_json: string }>(
      `SELECT id, created_at, record_json FROM notification_history ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
      ...bindings, limit + 1
    ).toArray();
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      notifications: page.map(row => JSON.parse(row.record_json) as PushNotificationAuditRecord),
      nextCursor: rows.length > limit && last ? `${last.created_at}|${last.id}` : null,
    };
  }

  prune(before: string): void {
    this.sql.exec('DELETE FROM notification_history WHERE created_at < ?', before);
  }
}
