import { CallToolResult } from '@aglit-ai/types';
import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BaseAppleTool } from '../../base-apple-tool';

interface CallRow {
  id: number;
  date: number | null;
  duration: number | null;
  answered: number | null;
  originated: number | null;
  callType: number | null;
  address: string | null;
  isoCountryCode: string | null;
  location: string | null;
  displayName: string | null;
}

interface CallRecord {
  id: number;
  timestamp: string;
  direction: 'incoming' | 'outgoing';
  status: 'missed' | 'answered' | 'voicemail' | 'unknown';
  durationSeconds: number | null;
  address: string | null;
  displayName: string | null;
  isoCountryCode: string | null;
  location: string | null;
  raw: CallRow;
}

const APPLE_EPOCH_OFFSET_MS = 978307200000;
const CALL_HISTORY_PATHS = [
  ['Library', 'Application Support', 'CallHistoryDB', 'CallHistory.storedata'],
  ['Library', 'Application Support', 'CallHistoryTransactions', 'CallHistory.storedata'],
  [
    'Library',
    'Application Support',
    'com.apple.TelephonyUtilities',
    'CallHistoryDB',
    'CallHistory.storedata',
  ],
] as const;

const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 10;

export class ListPhoneCallsTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_phone_list_calls';
  }

  get name(): string {
    return 'p1_app_phone_list_calls';
  }

  get displayName(): string {
    return 'List Phone Calls';
  }

  get description(): string {
    return 'List recent phone calls (missed, answered, outgoing) from the macOS CallHistory database with timestamp-based pagination.';
  }

  get shortDescription(): string {
    return 'List phone calls';
  }

  get categories(): string[] {
    return ['Apple', 'Phone'];
  }

  get requiredAppleBundleId(): string | undefined {
    return undefined;
  }

  get desktopAppleBundleId(): string | undefined {
    return undefined;
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        limit: {
          type: 'number',
          description: `Maximum number of call records to return (default: ${DEFAULT_LIMIT}, max: ${MAX_LIMIT})`,
          default: DEFAULT_LIMIT,
          minimum: 1,
          maximum: MAX_LIMIT,
        },
        cursor: {
          type: 'string',
          description:
            'Pagination cursor from a previous response (ISO timestamp). When provided, returns calls strictly older than this timestamp.',
        },
        includeAnswered: {
          type: 'boolean',
          description: 'Whether to include answered calls. Default: true.',
          default: true,
        },
        includeOutgoing: {
          type: 'boolean',
          description: 'Whether to include outgoing calls. Default: true.',
          default: true,
        },
      },
      required: [],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const {
        limit = DEFAULT_LIMIT,
        cursor,
        includeAnswered = true,
        includeOutgoing = true,
      } = args ?? {};

      const effectiveLimit = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
      const cursorMs = this.parseCursor(cursor);
      const appleCursorMs = cursorMs !== null ? cursorMs - APPLE_EPOCH_OFFSET_MS : null;

      const dbPath = this.resolveCallHistoryPath();
      if (!dbPath) {
        return this.formatErrorResult(
          [
            'Call history database not found. Place or receive a phone call on this Mac to initialize it.',
            '',
            '**Troubleshooting**',
            '- Sign in to FaceTime and the Phone app with your Apple ID on this Mac.',
            '- On your iPhone, enable Calls on Other Devices for this Mac (Settings → Phone → Calls on Other Devices).',
            '- After enabling, place or receive a call to sync the history, then retry.',
          ].join('\n')
        );
      }

      let db: Database.Database | null = null;
      try {
        db = new Database(dbPath, { readonly: true, fileMustExist: true });
        db.pragma('query_only = ON');

        const rows = this.fetchCalls(
          db,
          effectiveLimit,
          appleCursorMs,
          includeAnswered,
          includeOutgoing
        );
        const calls = rows.reduce<CallRecord[]>((acc, row) => {
          const mapped = this.mapCallRow(row);
          if (mapped) {
            acc.push(mapped);
          }
          return acc;
        }, []);

        const hasMore = calls.length === effectiveLimit;
        const nextCursor = hasMore && calls.length > 0 ? calls[calls.length - 1].timestamp : null;

        const summary = this.buildSummary(
          calls,
          effectiveLimit,
          includeAnswered,
          includeOutgoing,
          !!cursor
        );

        return this.formatSuccessResult(summary, {
          calls,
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
      console.error('❌ [ListPhoneCalls] Execution failed:', error);
      const base = error.message || 'Failed to list phone calls';
      return this.formatErrorResult(`${base}${this.buildTroubleshootingHint(error)}`);
    }
  }

  private resolveCallHistoryPath(): string | null {
    const home = os.homedir();
    for (const segments of CALL_HISTORY_PATHS) {
      const candidate = path.join(home, ...segments);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return null;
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

  private fetchCalls(
    db: Database.Database,
    limit: number,
    appleCursorMs: number | null,
    includeAnswered: boolean,
    includeOutgoing: boolean
  ): CallRow[] {
    const cursorClause =
      appleCursorMs !== null
        ? `
        AND (
          CASE
            WHEN rec.ZDATE IS NOT NULL AND rec.ZDATE > 1000000000000000 THEN rec.ZDATE / 1000000
            WHEN rec.ZDATE IS NOT NULL AND rec.ZDATE > 1000000000 THEN rec.ZDATE
            WHEN rec.ZDATE IS NOT NULL THEN rec.ZDATE * 1000
            ELSE 0
          END
        ) < :cursor
      `
        : '';

    const answeredClause = includeAnswered ? '' : 'AND rec.ZANSWERED = 0';
    const outgoingClause = includeOutgoing ? '' : 'AND rec.ZORIGINATED = 0';

    const query = `
      SELECT
        rec.Z_PK AS id,
        rec.ZDATE AS date,
        rec.ZDURATION AS duration,
        rec.ZANSWERED AS answered,
        rec.ZORIGINATED AS originated,
        rec.ZCALLTYPE AS callType,
        rec.ZADDRESS AS address,
        rec.ZISO_COUNTRY_CODE AS isoCountryCode,
        rec.ZLOCATION AS location,
        rec.ZNAME AS displayName
      FROM ZCALLRECORD rec
      WHERE rec.ZDATE IS NOT NULL
        ${answeredClause}
        ${outgoingClause}
        ${cursorClause}
      ORDER BY rec.ZDATE DESC
      LIMIT :limit
    `;

    const stmt = db.prepare<CallRow>(query);
    const rows = stmt.all({
      limit,
      cursor: appleCursorMs ?? undefined,
    } as any);
    return rows as CallRow[];
  }

  private mapCallRow(row: CallRow): CallRecord | null {
    const unixMs = this.normalizeAppleTimestamp(row.date);
    if (!unixMs) {
      return null;
    }

    const direction = row.originated === 1 ? 'outgoing' : 'incoming';
    let status: 'missed' | 'answered' | 'voicemail' | 'unknown' = 'unknown';

    if (row.answered === 1) {
      status = 'answered';
    } else if (row.originated === 1 && row.answered === 0) {
      status = 'missed';
    } else if (row.originated === 0 && row.answered === 0) {
      status = 'missed';
    }

    if (row.callType === 8 || row.callType === 16) {
      status = 'voicemail';
    }

    const displayName = row.displayName || row.location || null;
    const address = row.address || null;

    return {
      id: row.id,
      timestamp: new Date(unixMs).toISOString(),
      direction,
      status,
      durationSeconds:
        typeof row.duration === 'number' ? Math.max(0, Math.round(row.duration)) : null,
      address,
      displayName,
      isoCountryCode: row.isoCountryCode,
      location: row.location,
      raw: row,
    };
  }

  private normalizeAppleTimestamp(value: number | null): number | null {
    if (typeof value !== 'number' || value <= 0) {
      return null;
    }

    let base: number;
    if (value > 1_000_000_000_000_000) {
      base = value / 1_000_000;
    } else if (value > 1_000_000_000_000) {
      base = value / 1_000;
    } else if (value > 1_000_000_000) {
      base = value;
    } else {
      base = value * 1000;
    }

    return Math.round(base + APPLE_EPOCH_OFFSET_MS);
  }

  private buildSummary(
    calls: CallRecord[],
    limit: number,
    includeAnswered: boolean,
    includeOutgoing: boolean,
    paginated: boolean
  ): string {
    if (calls.length === 0) {
      return '📞 **Phone Calls**\n\nNo call records found for the selected filters.';
    }

    const filters: string[] = [];
    if (!includeOutgoing) {
      filters.push('incoming-only');
    }
    if (!includeAnswered) {
      filters.push('missed-only');
    }

    const filterLabel = filters.length > 0 ? ` (${filters.join(', ')})` : '';
    const header = `📞 **Phone Calls${filterLabel} (${calls.length}/${limit})**`;

    const bulletLines = calls.slice(0, Math.min(calls.length, 8)).map(call => {
      const timestamp = new Date(call.timestamp).toLocaleString();
      const who = call.displayName || call.address || 'Unknown';
      const directionEmoji = call.direction === 'outgoing' ? '📤' : '📥';
      const statusLabel =
        call.status === 'answered'
          ? 'answered'
          : call.status === 'voicemail'
            ? 'voicemail'
            : call.status === 'missed'
              ? 'missed'
              : 'unknown';
      const duration = call.durationSeconds ? ` • ${call.durationSeconds}s` : '';
      return `- ${directionEmoji} **${who}** • ${timestamp} • ${statusLabel}${duration}`;
    });

    if (calls.length > bulletLines.length) {
      bulletLines.push(
        `…and ${calls.length - bulletLines.length} more. Use the cursor to fetch older calls.`
      );
    } else if (paginated && calls.length === limit) {
      bulletLines.push('Use the returned cursor to fetch older calls.');
    }

    return `${header}\n\n${bulletLines.join('\n')}`;
  }

  private buildTroubleshootingHint(error: any): string {
    const text = typeof error === 'string' ? error : (error?.message ?? '');
    const lower = text.toLowerCase();
    const hints: string[] = [];

    if (lower.includes('permission denied') || lower.includes('unable to open database file')) {
      hints.push(
        'Grant the desktop app **Full Disk Access** (System Settings → Privacy & Security) so it can read call history data.'
      );
    }

    if (hints.length === 0) {
      return '\n\n**Troubleshooting**\n- Confirm call history appears in the FaceTime app on this Mac, then retry.';
    }

    return `\n\n**Troubleshooting**\n${hints.map(h => `- ${h}`).join('\n')}`;
  }
}
