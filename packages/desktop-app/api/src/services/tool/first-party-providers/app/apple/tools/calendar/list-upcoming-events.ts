import { CallToolResult } from '@aglit-ai/types';
import { promises as fs } from 'fs';
import * as path from 'path';

import { BaseAppleTool } from '../../base-apple-tool';
import {
  CalendarDirectory,
  discoverCalendarDirectories,
  parseEventFromIcs,
  resolveCalendars,
} from './calendar-service';
import { runEventKitListEvents } from './eventkit-bridge';

interface CalendarEventRecord {
  title: string;
  calendar: string;
  startIso: string;
  endIso: string;
  location: string;
  url: string;
  notes: string;
  allDay: boolean;
  timezone?: string;
}

const MAX_DAYS_AHEAD = 30;
const DEFAULT_DAYS_AHEAD = 7;
const MAX_NOTES_LENGTH = 400;

export class ListUpcomingEventsTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_list_upcoming_events';
  }

  get name(): string {
    return 'p1_app_list_upcoming_events';
  }

  get displayName(): string {
    return 'List Upcoming Events';
  }

  get description(): string {
    return 'List upcoming Calendar events within the next N days (default 7) with human-readable summaries.';
  }

  get shortDescription(): string {
    return 'List upcoming events';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'com.apple.iCal';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.iCal';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        calendar_names: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional array of calendar names to include. Defaults to all calendars.',
        },
        days_ahead: {
          type: 'number',
          description: 'Number of days to look ahead (default: 7, max: 30)',
          minimum: 1,
          maximum: MAX_DAYS_AHEAD,
          default: DEFAULT_DAYS_AHEAD,
        },
      },
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { calendar_names, days_ahead = DEFAULT_DAYS_AHEAD } = args;
      const days = this.normalizeDays(days_ahead);
      const now = new Date();
      const windowStart = now.getTime();
      const windowEnd = windowStart + days * 24 * 60 * 60 * 1000;

      const startIso = new Date(windowStart).toISOString();
      const endIso = new Date(windowEnd).toISOString();
      const eventKitResult = await runEventKitListEvents({
        startIso,
        endIso,
        calendars:
          Array.isArray(calendar_names) && calendar_names.length > 0 ? calendar_names : undefined,
        limit: 500,
      });

      let eventKitErrorNote: string | undefined;

      if (eventKitResult.error) {
        eventKitErrorNote = eventKitResult.error;
        console.warn('⚠️ [ListUpcomingEventsTool] EventKit fallback failed:', eventKitResult.error);
      } else if (eventKitResult.data) {
        const missingSet = new Set<string>(
          (eventKitResult.data.missing ?? []).map(name => name.trim()).filter(Boolean)
        );

        const eventsFromEventKit: CalendarEventRecord[] = (eventKitResult.data.events ?? [])
          .map(event => ({
            title: event.title ?? '',
            calendar: event.calendar ?? '',
            startIso: event.start,
            endIso: event.end,
            location: event.location ?? '',
            url: event.url ?? '',
            notes: this.truncateNotes(event.notes ?? ''),
            allDay: Boolean(event.allDay),
            timezone: event.timezone ?? undefined,
          }))
          .filter(event => event.startIso);

        eventsFromEventKit.sort(
          (a, b) => new Date(a.startIso).getTime() - new Date(b.startIso).getTime()
        );

        if (eventsFromEventKit.length === 0) {
          const missingNote =
            missingSet.size > 0
              ? `\n\n⚠️ Calendars not found: ${Array.from(missingSet).join(', ')}`
              : '';
          return this.formatSuccessResult(
            `📅 **No upcoming events in the next ${days} day${days === 1 ? '' : 's'}.**${missingNote}`
          );
        }

        const message = this.buildSummary(eventsFromEventKit, days);
        const missingNote =
          missingSet.size > 0
            ? `\n\n⚠️ Calendars not found: ${Array.from(missingSet).join(', ')}`
            : '';

        return this.formatSuccessResult(`${message}${missingNote}`, { events: eventsFromEventKit });
      }

      const calendars = await discoverCalendarDirectories();
      const { matched, missing } = resolveCalendars(calendars, calendar_names);

      if (matched.length === 0) {
        const message =
          missing.length > 0
            ? `No calendars matched the requested names: ${missing.join(', ')}`
            : 'No calendars were found in the local Calendar directory.';
        const note = eventKitErrorNote ? `\n\nEventKit fallback error: ${eventKitErrorNote}` : '';
        return this.formatErrorResult(`${message}${note}`.trim());
      }

      const events = await this.collectEvents(matched, windowStart, windowEnd);

      if (events.length === 0) {
        const missingNote =
          missing.length > 0 ? `\n\n⚠️ Calendars not found: ${missing.join(', ')}` : '';
        const eventKitNote = eventKitErrorNote
          ? `\n\n⚠️ EventKit fallback error: ${eventKitErrorNote}`
          : '';
        return this.formatSuccessResult(
          `📅 **No upcoming events in the next ${days} day${days === 1 ? '' : 's'}.**${missingNote}${eventKitNote}`
        );
      }

      const message = this.buildSummary(events, days);
      const missingNote =
        missing.length > 0 ? `\n\n⚠️ Calendars not found: ${missing.join(', ')}` : '';

      return this.formatSuccessResult(`${message}${missingNote}`, { events });
    } catch (error: any) {
      console.error('❌ [ListUpcomingEventsTool] Error:', error);
      return this.formatErrorResult(error.message || 'Failed to list upcoming events');
    }
  }

  private normalizeDays(value: unknown): number {
    const parsed = typeof value === 'number' ? value : parseInt(String(value), 10);
    if (!Number.isFinite(parsed)) {
      return DEFAULT_DAYS_AHEAD;
    }
    return Math.min(Math.max(Math.floor(parsed), 1), MAX_DAYS_AHEAD);
  }

  private async collectEvents(
    calendars: CalendarDirectory[],
    windowStartMs: number,
    windowEndMs: number
  ): Promise<CalendarEventRecord[]> {
    const events: CalendarEventRecord[] = [];

    for (const calendar of calendars) {
      let eventFiles: string[] = [];
      try {
        const entries = await fs.readdir(calendar.eventsPath);
        eventFiles = entries.filter(name => name.toLowerCase().endsWith('.ics'));
      } catch (error: any) {
        if (error?.code !== 'ENOENT') {
          console.warn(
            `⚠️ [ListUpcomingEventsTool] Unable to read events for ${calendar.name}:`,
            error
          );
        }
        continue;
      }

      for (const fileName of eventFiles) {
        const filePath = path.join(calendar.eventsPath, fileName);
        try {
          const content = await fs.readFile(filePath, 'utf-8');
          const parsed = parseEventFromIcs(content);
          if (!parsed) continue;

          const startMs = parsed.start.getTime();
          if (Number.isNaN(startMs) || startMs < windowStartMs || startMs > windowEndMs) continue;

          const endMs = parsed.end.getTime();
          events.push({
            title: parsed.title,
            calendar: calendar.name,
            startIso: parsed.start.toISOString(),
            endIso: Number.isNaN(endMs) ? parsed.start.toISOString() : parsed.end.toISOString(),
            location: parsed.location,
            url: parsed.url,
            notes: this.truncateNotes(parsed.notes),
            allDay: parsed.allDay,
            timezone: parsed.timezone,
          });
        } catch (error) {
          console.warn(`⚠️ [ListUpcomingEventsTool] Failed to parse ${filePath}:`, error);
        }
      }
    }

    return events
      .filter(event => event.startIso.length > 0)
      .sort((a, b) => new Date(a.startIso).getTime() - new Date(b.startIso).getTime());
  }

  private buildSummary(events: CalendarEventRecord[], days: number): string {
    const now = new Date();
    const end = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

    const dateRangeFormatter = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
    });

    const dateFormatter = new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });

    const dateTimeFormatter = new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    });

    const rangeText = `${dateRangeFormatter.format(now)} → ${dateRangeFormatter.format(end)}`;
    const lines: string[] = [
      `📅 **Upcoming events (next ${days} day${days === 1 ? '' : 's'}) — ${rangeText}**`,
      '',
    ];

    events.forEach((event, index) => {
      const start = new Date(event.startIso);
      const endDate = new Date(event.endIso);

      const timeText = event.allDay
        ? `${dateFormatter.format(start)} — All day`
        : `${dateTimeFormatter.format(start)} → ${dateTimeFormatter.format(endDate)}`;

      const calendarLabel = event.calendar || 'Calendar';
      const timezoneLabel = !event.allDay && event.timezone ? ` (${event.timezone})` : '';

      lines.push(`${index + 1}. **${event.title || 'Untitled event'}** (${calendarLabel})`);
      lines.push(`   ${timeText}${timezoneLabel}`);

      if (event.location) {
        lines.push(`   📍 ${event.location}`);
      }

      if (event.notes) {
        const truncatedNotes =
          event.notes.length > 240 ? `${event.notes.slice(0, 240).trimEnd()}…` : event.notes;
        lines.push(`   📝 ${truncatedNotes}`);
      }

      if (event.url) {
        lines.push(`   🔗 ${event.url}`);
      }

      lines.push('');
    });

    return lines.join('\n').trim();
  }

  private truncateNotes(notes: string): string {
    if (!notes) return '';
    const normalized = notes.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
    if (normalized.length <= MAX_NOTES_LENGTH) {
      return normalized;
    }
    return `${normalized.slice(0, MAX_NOTES_LENGTH).trimEnd()}…`;
  }
}
