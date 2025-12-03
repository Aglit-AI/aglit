import { CallToolResult } from '@aglit-ai/types';
import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BaseMessageTool } from './base-message-tool';

interface MessageRow {
  messageRowId: number;
  messageGuid: string;
  text: string | null;
  attributedBody?: Buffer | null;
  date: number | null;
  dateMs?: number | null;
  dateRead: number | null;
  dateDelivered: number | null;
  isFromMe: number;
  hasAttachments: number | null;
  handleIdentifier: string | null;
  handleCountry: string | null;
  chatRowId: number;
  chatIdentifier: string | null;
  chatDisplayName: string | null;
  chatService: string | null;
}

interface ParticipantRow {
  identifier: string | null;
  displayName?: string | null;
}

const APPLE_EPOCH_OFFSET_MS = 978307200000;
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 10;

export class ListMessagesTool extends BaseMessageTool {
  get id(): string {
    return 'p1_app_list_messages';
  }

  get name(): string {
    return 'p1_app_list_messages';
  }

  get displayName(): string {
    return 'List Messages';
  }

  get description(): string {
    return 'List recent inbound SMS/iMessage conversations from the macOS Messages database with pagination support.';
  }

  get shortDescription(): string {
    return 'List text messages';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        limit: {
          type: 'number',
          description: `Maximum number of messages to return (default: ${DEFAULT_LIMIT}, max: ${MAX_LIMIT})`,
          default: DEFAULT_LIMIT,
          minimum: 1,
          maximum: MAX_LIMIT,
        },
        cursor: {
          type: 'string',
          description:
            'Pagination cursor from a previous response (ISO timestamp). When provided, returns messages strictly older than this timestamp.',
        },
        includeOutgoing: {
          type: 'boolean',
          description: 'Whether to include messages sent by the current user (default: false).',
          default: false,
        },
      },
      required: [],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { limit = DEFAULT_LIMIT, cursor, includeOutgoing = false } = args ?? {};
      const effectiveLimit = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);

      const dbPath = this.resolveMessagesDatabasePath();
      if (!dbPath) {
        return this.formatErrorResult(
          [
            'Messages database not found. Open the Messages app at least once to initialize it.',
            '',
            '**Troubleshooting**',
            '- Make sure you are signed into Messages on this Mac (Messages → Settings → iMessage).',
            '- If you use an iPhone, enable Text Message Forwarding for this Mac in iOS Settings → Messages.',
            '- After enabling, send or receive a message to create the local database and then retry.',
          ].join('\n')
        );
      }

      const cursorMs = this.parseCursor(cursor);
      const appleCursorMs = cursorMs !== null ? cursorMs - APPLE_EPOCH_OFFSET_MS : null;

      let db: Database.Database | null = null;
      try {
        db = new Database(dbPath, { readonly: true, fileMustExist: true });
        db.pragma('query_only = ON');

        const rows = this.fetchMessages(db, effectiveLimit, appleCursorMs, includeOutgoing);
        const participantsStmt = db.prepare(
          `
            SELECT
              h.id AS identifier
            FROM chat_handle_join chj
            JOIN handle h ON h.ROWID = chj.handle_id
            WHERE chj.chat_id = @chatId
          `
        );

        const messages = rows
          .map(row => {
            const unixMs = this.normalizeAppleTimestamp(row.dateMs ?? null, row.date);
            const deliveredMs = this.normalizeAppleTimestamp(null, row.dateDelivered ?? null);
            const readMs = this.normalizeAppleTimestamp(null, row.dateRead ?? null);

            const participantRows = participantsStmt.all({
              chatId: row.chatRowId,
            }) as ParticipantRow[];
            const participants = participantRows.map(participant => ({
              identifier: participant?.identifier ?? null,
              displayName: participant?.displayName ?? null,
            }));

            const senderIdentifier = row.handleIdentifier ?? null;
            const senderDisplay =
              senderIdentifier || row.chatDisplayName || row.chatIdentifier || 'Unknown sender';

            return {
              id: row.messageGuid ?? `message-${row.messageRowId}`,
              chatId: row.chatIdentifier ?? null,
              chatDisplayName: row.chatDisplayName ?? null,
              service: row.chatService ?? null,
              senderIdentifier,
              senderDisplayName: senderDisplay,
              isFromSelf: row.isFromMe === 1,
              text: this.normalizeMessageText(row),
              hasAttachments: row.hasAttachments === 1,
              timestamp: unixMs ? new Date(unixMs).toISOString() : null,
              deliveredAt: deliveredMs ? new Date(deliveredMs).toISOString() : null,
              readAt: readMs ? new Date(readMs).toISOString() : null,
              participants,
              raw: {
                rowId: row.messageRowId,
                date: row.date,
                dateMs: row.dateMs,
                dateRead: row.dateRead,
                dateDelivered: row.dateDelivered,
              },
            };
          })
          .filter(msg => !!msg.text || msg.hasAttachments);

        const hasMore = messages.length === effectiveLimit;
        const nextCursor =
          hasMore && messages.length > 0 ? messages[messages.length - 1].timestamp : null;

        const summary = this.buildSummary(messages, effectiveLimit, includeOutgoing, !!cursor);

        return this.formatSuccessResult(summary, {
          messages,
          pagination: {
            limit: effectiveLimit,
            hasMore,
            nextCursor,
          },
        });
      } finally {
        if (db) {
          db.close();
        }
      }
    } catch (error: any) {
      console.error('❌ [ListMessages] Execution failed:', error);
      const base = error.message || 'Failed to list messages';
      return this.formatErrorResult(`${base}${this.buildTroubleshootingHint(error)}`);
    }
  }

  private resolveMessagesDatabasePath(): string | null {
    const home = os.homedir();
    const candidates = [
      path.join(home, 'Library', 'Messages', 'chat.db'),
      path.join(home, 'Library', 'Messages', 'chat.db-wal'), // just in case WAL file is needed
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        // If WAL exists, prefer the primary chat.db
        if (candidate.endsWith('.db')) {
          return candidate;
        }
        // Keep track in case only WAL is found (unlikely)
      }
    }

    const chatDb = path.join(home, 'Library', 'Messages', 'chat.db');
    return fs.existsSync(chatDb) ? chatDb : null;
  }

  private parseCursor(cursor?: string | null): number | null {
    if (!cursor || typeof cursor !== 'string') {
      return null;
    }

    const timestamp = Date.parse(cursor);
    if (Number.isNaN(timestamp)) {
      throw new Error('Invalid cursor format. Expected ISO timestamp.');
    }
    return timestamp;
  }

  private fetchMessages(
    db: Database.Database,
    limit: number,
    appleCursorMs: number | null,
    includeOutgoing: boolean
  ): MessageRow[] {
    const hasDateMs = this.columnExists(db, 'message', 'date_ms');
    const timestampExpression = hasDateMs
      ? `CASE
            WHEN m.date_ms IS NOT NULL AND m.date_ms > 0 THEN m.date_ms
            WHEN m.date IS NOT NULL AND m.date > 1000000000000000 THEN m.date / 1000000
            WHEN m.date IS NOT NULL AND m.date > 1000000000 THEN m.date
            WHEN m.date IS NOT NULL AND m.date > 0 THEN m.date * 1000
            ELSE 0
          END`
      : `CASE
            WHEN m.date IS NOT NULL AND m.date > 1000000000000000 THEN m.date / 1000000
            WHEN m.date IS NOT NULL AND m.date > 1000000000 THEN m.date
            WHEN m.date IS NOT NULL AND m.date > 0 THEN m.date * 1000
            ELSE 0
          END`;

    const cursorClause =
      appleCursorMs !== null
        ? `
        AND (
          ${timestampExpression}
        ) < :cursor
      `
        : '';

    const directionClause = includeOutgoing ? '' : 'AND m.is_from_me = 0';

    const dateMsSelect = hasDateMs ? 'm.date_ms AS dateMs,' : 'NULL AS dateMs,';

    const query = `
      SELECT
        m.ROWID AS messageRowId,
        m.guid AS messageGuid,
        m.text,
        m.attributedBody,
        m.date AS date,
        ${dateMsSelect}
        m.date_read AS dateRead,
        m.date_delivered AS dateDelivered,
        m.is_from_me AS isFromMe,
        m.cache_has_attachments AS hasAttachments,
        h.id AS handleIdentifier,
        ${this.columnExists(db, 'handle', 'country') ? 'h.country AS handleCountry,' : 'NULL AS handleCountry,'}
        c.ROWID AS chatRowId,
        c.chat_identifier AS chatIdentifier,
        c.display_name AS chatDisplayName,
        c.service_name AS chatService
      FROM message m
      JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
      JOIN chat c ON c.ROWID = cmj.chat_id
      LEFT JOIN handle h ON h.ROWID = m.handle_id
      WHERE m.item_type = 0
        AND (m.text IS NOT NULL OR m.cache_has_attachments = 1)
        ${directionClause}
        ${cursorClause}
      GROUP BY m.ROWID, c.ROWID
      ORDER BY m.date DESC
      LIMIT :limit
    `;

    const stmt = db.prepare(query);
    const rows = stmt.all({
      limit,
      cursor: appleCursorMs ?? undefined,
    }) as MessageRow[];
    return rows;
  }

  private buildTroubleshootingHint(error: any): string {
    const text = typeof error === 'string' ? error : (error?.message ?? '');
    const hints: string[] = [];

    const lower = text.toLowerCase();
    if (lower.includes('permission denied') || lower.includes('unable to open database file')) {
      hints.push(
        'Grant the desktop app **Full Disk Access** (System Settings → Privacy & Security) so it can read Messages data.'
      );
    }
    if (!lower) {
      return '';
    }
    if (hints.length === 0) {
      return '\n\n**Troubleshooting**\n- Verify you can view the same conversations in the Messages app on this Mac, then retry.';
    }
    return `\n\n**Troubleshooting**\n${hints.map(h => `- ${h}`).join('\n')}`;
  }

  private columnExists(db: Database.Database, table: string, column: string): boolean {
    const stmt = db.prepare(`PRAGMA table_info(${table})`);
    const rows = stmt.all() as Array<{ name?: string }>;
    return rows.some(row => row.name?.toLowerCase() === column.toLowerCase());
  }

  private normalizeAppleTimestamp(dateMs: number | null, date: number | null): number | null {
    let base: number | null = null;

    if (typeof dateMs === 'number' && dateMs > 0) {
      base = dateMs;
    } else if (typeof date === 'number' && date > 0) {
      const value = date;
      if (value > 1_000_000_000_000_000) {
        base = Math.round(value / 1_000_000); // nanoseconds -> milliseconds
      } else if (value > 1_000_000_000_000) {
        base = Math.round(value / 1_000); // microseconds -> milliseconds
      } else if (value > 1_000_000_000) {
        base = Math.round(value); // already milliseconds
      } else {
        base = Math.round(value * 1000); // seconds -> milliseconds
      }
    }

    if (base === null) {
      return null;
    }

    return base + APPLE_EPOCH_OFFSET_MS;
  }

  private normalizeMessageText(row: MessageRow): string | null {
    if (row.text && row.text.trim().length > 0) {
      return row.text.trim();
    }

    if (row.attributedBody && row.attributedBody.length > 0) {
      try {
        const decoded = row.attributedBody
          .toString('utf8')
          .replace(/\u0000/g, '')
          .trim();
        if (decoded.length > 0) {
          return decoded;
        }
      } catch {
        // Ignore decoding failures
      }
    }

    return null;
  }

  private buildSummary(
    messages: any[],
    limit: number,
    includeOutgoing: boolean,
    paginated: boolean
  ): string {
    if (messages.length === 0) {
      return includeOutgoing
        ? '💬 **Messages**\n\nNo messages found for the selected filters.'
        : '💬 **Messages**\n\nNo inbound messages found.';
    }

    const header = includeOutgoing
      ? `💬 **Messages (${messages.length}/${limit})**`
      : `💬 **Inbound Messages (${messages.length}/${limit})**`;

    const bulletLines = messages.slice(0, Math.min(messages.length, 8)).map(msg => {
      const timestamp = msg.timestamp ? new Date(msg.timestamp).toLocaleString() : 'Unknown time';
      const sender = msg.isFromSelf ? 'You' : msg.senderDisplayName || 'Unknown sender';
      const preview = msg.text
        ? msg.text.replace(/\s+/g, ' ').trim()
        : msg.hasAttachments
          ? '[Attachment]'
          : '(no text)';
      const clipped = preview.length > 120 ? `${preview.slice(0, 117)}…` : preview;
      return `- **${sender}** • ${timestamp}\n  ${clipped}`;
    });

    if (messages.length > bulletLines.length) {
      bulletLines.push(
        `…and ${messages.length - bulletLines.length} more. Use the cursor to fetch older messages.`
      );
    } else if (paginated && messages.length === limit) {
      bulletLines.push('Use the returned cursor to fetch older messages.');
    }

    return `${header}\n\n${bulletLines.join('\n')}`;
  }
}
