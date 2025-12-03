import { CallToolResult } from '@aglit-ai/types';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { execFile } from 'child_process';
import plist from 'plist';

import { BaseAppleTool } from '../../base-apple-tool';

/**
 * List all available calendars in Apple Calendar
 */
export class ListCalendarsTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_list_calendars';
  }

  get name(): string {
    return 'p1_app_list_calendars';
  }

  get displayName(): string {
    return 'List Calendars';
  }

  get description(): string {
    return 'List all available calendars in Apple Calendar with event counts';
  }

  get shortDescription(): string {
    return 'List all calendars';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'Calendar';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.iCal';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {},
      required: [],
    };
  }

  async execute(_args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const [filesystemCalendars, sqliteCalendars] = await Promise.all([
        this.collectCalendarsFromFilesystem(),
        this.collectCalendarsFromDatabase().catch(() => []),
      ]);

      const combined = new Map<string, { name: string; store?: string; eventCount: number }>();

      for (const calendar of [...filesystemCalendars, ...sqliteCalendars]) {
        const key = `${calendar.name.toLowerCase()}::${calendar.store?.toLowerCase() ?? ''}`;
        const existing = combined.get(key);
        if (!existing || calendar.eventCount > existing.eventCount) {
          combined.set(key, calendar);
        }
      }

      const calendars = Array.from(combined.values());

      if (calendars.length === 0) {
        return this.formatSuccessResult(
          '📅 **Available Calendars**\n\nNo calendars were found. Make sure the Calendar app has been set up and that this tool has permission to read the calendar files.'
        );
      }

      const formattedList = calendars
        .map((calendar, index) => {
          const storeSuffix = calendar.store ? ` — ${calendar.store}` : '';
          return `${index + 1}. ${calendar.name}${storeSuffix} (${calendar.eventCount} ${calendar.eventCount === 1 ? 'event' : 'events'})`;
        })
        .join('\n');

      return this.formatSuccessResult(
        `📅 **Available Calendars**\n\n📅 Available calendars (${calendars.length} total):\n${formattedList}`
      );
    } catch (error: any) {
      console.error(`❌ [ListCalendarsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list calendars');
    }
  }

  private async collectCalendarsFromFilesystem(): Promise<
    Array<{ name: string; store?: string; eventCount: number }>
  > {
    const candidateRoots = [
      path.join(
        os.homedir(),
        'Library',
        'Group Containers',
        'group.com.apple.calendar',
        'Library',
        'Calendars'
      ),
      path.join(os.homedir(), 'Library', 'Calendars'),
    ];

    const results: Array<{ name: string; store?: string; eventCount: number }> = [];
    const seen = new Set<string>();

    for (const root of candidateRoots) {
      try {
        const entries = await fs.readdir(root, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory() || !entry.name.endsWith('.calendar')) {
            continue;
          }

          const calendarDir = path.join(root, entry.name);
          const identifier = calendarDir;
          if (seen.has(identifier)) {
            continue;
          }

          const infoPath = path.join(calendarDir, 'Info.plist');
          let name = entry.name.replace(/\.calendar$/i, '') || 'Untitled Calendar';
          let store: string | undefined;

          try {
            const buffer = await fs.readFile(infoPath);
            const info = plist.parse(buffer.toString()) as Record<string, any>;
            if (typeof info?.Title === 'string' && info.Title.trim()) {
              name = info.Title.trim();
            }
            if (typeof info?.SourceTitle === 'string' && info.SourceTitle.trim()) {
              store = info.SourceTitle.trim();
            } else if (
              typeof info?.CalDAVAccountDescription === 'string' &&
              info.CalDAVAccountDescription.trim()
            ) {
              store = info.CalDAVAccountDescription.trim();
            }
          } catch (error) {
            // Ignore plist parsing errors and fall back to the directory name
          }

          let eventCount = 0;
          try {
            const eventsDir = path.join(calendarDir, 'Events');
            const eventEntries = await fs.readdir(eventsDir);
            eventCount = eventEntries.filter(fname => fname.toLowerCase().endsWith('.ics')).length;
          } catch (error) {
            // Ignore missing Events directory
          }

          results.push({ name, store, eventCount });
          seen.add(identifier);
        }
      } catch (error) {
        // Ignore roots that are not present or accessible
      }
    }

    return results;
  }

  private async collectCalendarsFromDatabase(): Promise<
    Array<{ name: string; store?: string; eventCount: number }>
  > {
    const dbPath = path.join(
      os.homedir(),
      'Library',
      'Group Containers',
      'group.com.apple.calendar',
      'Calendar.sqlitedb'
    );

    try {
      await fs.access(dbPath);
    } catch (error) {
      return [];
    }

    const execSqlite = promisify(execFile);
    const query = `SELECT Calendar.title AS title, Store.name AS store_name, COUNT(CalendarItem.ROWID) AS event_count\nFROM Calendar\nLEFT JOIN CalendarItem ON Calendar.ROWID = CalendarItem.calendar_id\nLEFT JOIN Store ON Calendar.store_id = Store.ROWID\nGROUP BY Calendar.ROWID\nORDER BY Calendar.display_order ASC, LOWER(Calendar.title);`;

    try {
      const { stdout } = await execSqlite('/usr/bin/sqlite3', ['-separator', '||', dbPath, query]);
      return stdout
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => {
          const [namePart = '', storePart = '', countPart = '0'] = line.split('||');
          const name = namePart.trim() || 'Untitled Calendar';
          const store = storePart.trim() || undefined;
          const eventCount = Number(countPart) || 0;
          return { name, store, eventCount };
        });
    } catch (error) {
      console.warn('⚠️ [ListCalendarsTool] SQLite query failed:', error);
      return [];
    }
  }
}
