import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { runEventKitCreate, runEventKitListEvents } from './eventkit-bridge';

const MAX_DAYS_AHEAD = 30;
const DEFAULT_DAYS_AHEAD = 7;
const MAX_NOTES_LENGTH = 400;

/**
 * Unified Calendar tool with action-based routing.
 * Actions: list, create, update, delete
 */
export class CalendarTool extends BaseAppleTool {
  get id(): string {
    return 'office_app_calendar';
  }

  get name(): string {
    return 'office_app_calendar';
  }

  get displayName(): string {
    return 'Calendar';
  }

  get description(): string {
    return 'Manage calendar events (list/create/update/delete) via the Calendar app.';
  }

  get shortDescription(): string {
    return 'Manage calendar events';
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

  get autoExecute(): boolean | string[] {
    return ['list']; // Read-only actions auto-execute
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { action } = args;

      if (!action) {
        return this.formatErrorResult('action is required');
      }

      switch (action) {
        case 'list':
          return await this.listEvents(args);
        case 'create':
          return await this.createEvent(args);
        case 'update':
          return await this.updateEvent(args);
        case 'delete':
          return await this.deleteEvent(args);
        default:
          return this.formatErrorResult(
            `Invalid action: ${action}. Use list, create, update, or delete.`
          );
      }
    } catch (error: any) {
      console.error('❌ [CalendarTool] Error:', error);
      return this.formatErrorResult(error.message || 'Failed to execute calendar operation');
    }
  }

  private async listEvents(args: any): Promise<CallToolResult> {
    const { calendarName, daysAhead = DEFAULT_DAYS_AHEAD } = args;

    const days = this.normalizeDays(daysAhead);
    const now = new Date();
    const windowStart = now.getTime();
    const windowEnd = windowStart + days * 24 * 60 * 60 * 1000;

    const startIso = new Date(windowStart).toISOString();
    const endIso = new Date(windowEnd).toISOString();

    const eventKitResult = await runEventKitListEvents({
      startIso,
      endIso,
      calendars: calendarName ? [calendarName] : undefined,
      limit: 500,
    });

    if (eventKitResult.error) {
      return this.formatErrorResult(`Failed to list events: ${eventKitResult.error}`);
    }

    const events = (eventKitResult.data?.events ?? []).map(event => ({
      id: `${event.calendar}-${event.start}-${event.title}`.replace(/\s+/g, '-'),
      title: event.title ?? '',
      calendar: event.calendar ?? '',
      startDate: event.start,
      endDate: event.end,
      location: event.location ?? '',
      notes: this.truncateNotes(event.notes ?? ''),
      allDay: Boolean(event.allDay),
    }));

    events.sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());

    if (events.length === 0) {
      return this.formatSuccessResult(
        `📅 **No upcoming events in the next ${days} day${days === 1 ? '' : 's'}.**`,
        { events: [], success: true, operation: 'list' }
      );
    }

    const summary = this.buildEventsSummary(events, days);
    return this.formatSuccessResult(summary, { events, success: true, operation: 'list' });
  }

  private async createEvent(args: any): Promise<CallToolResult> {
    const { eventTitle, startDate, endDate, calendarName, location, notes, allDay } = args;

    if (!eventTitle || !startDate) {
      return this.formatErrorResult('eventTitle and startDate are required for create action');
    }

    const startIso = this.parseToIsoString(startDate);
    let endIso: string;

    if (endDate) {
      endIso = this.parseToIsoString(endDate);
    } else {
      // Default to 1 hour after start
      const startDateObj = new Date(startIso);
      startDateObj.setHours(startDateObj.getHours() + 1);
      endIso = startDateObj.toISOString();
    }

    const result = await runEventKitCreate({
      title: eventTitle,
      startIso,
      endIso,
      calendar: calendarName || undefined,
      allDay: Boolean(allDay),
      location,
      notes,
    });

    if (result.error) {
      return this.formatErrorResult(`Failed to create event: ${result.error}`);
    }

    if (!result.data) {
      return this.formatErrorResult('No data returned from EventKit');
    }

    const { event, calendar_used } = result.data;

    const details = this.formatEventDetails(event, calendar_used);

    return this.formatSuccessResult(`📅 **Calendar Event Created**\n\n${details}`, {
      success: true,
      operation: 'create',
      events: [
        {
          id: `${calendar_used}-${event.start}-${event.title}`.replace(/\s+/g, '-'),
          title: event.title,
          startDate: event.start,
          endDate: event.end,
          location: event.location,
          calendar: calendar_used,
        },
      ],
    });
  }

  private async updateEvent(_args: any): Promise<CallToolResult> {
    // EventKit doesn't provide a simple update API via our bridge
    // For now, we return an error message suggesting delete + create
    return this.formatErrorResult(
      'Event updates are not yet supported. Please delete the event and create a new one.'
    );
  }

  private async deleteEvent(_args: any): Promise<CallToolResult> {
    // EventKit delete requires event identifier which we don't currently expose
    return this.formatErrorResult(
      'Event deletion is not yet supported via this tool. Use the Calendar app directly.'
    );
  }

  private normalizeDays(value: unknown): number {
    const parsed = typeof value === 'number' ? value : parseInt(String(value), 10);
    if (!Number.isFinite(parsed)) {
      return DEFAULT_DAYS_AHEAD;
    }
    return Math.min(Math.max(Math.floor(parsed), 1), MAX_DAYS_AHEAD);
  }

  private truncateNotes(notes: string): string {
    if (!notes) return '';
    const normalized = notes.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
    if (normalized.length <= MAX_NOTES_LENGTH) {
      return normalized;
    }
    return `${normalized.slice(0, MAX_NOTES_LENGTH).trimEnd()}…`;
  }

  private parseToIsoString(dateString: string): string {
    let date = new Date(dateString);

    if (isNaN(date.getTime())) {
      const withT = dateString.replace(' ', 'T');
      date = new Date(withT);
    }

    if (isNaN(date.getTime())) {
      throw new Error(`Invalid date format: ${dateString}. Use "YYYY-MM-DD HH:MM" or ISO format.`);
    }

    return date.toISOString();
  }

  private formatEventDetails(event: any, calendarUsed: string): string {
    const startDate = new Date(event.start);
    const endDate = new Date(event.end);
    const dateFormatter = new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: event.allDay ? undefined : 'numeric',
      minute: event.allDay ? undefined : '2-digit',
      timeZoneName: event.allDay ? undefined : 'short',
    });

    let details = `**${event.title}**\n`;
    details += `📅 ${dateFormatter.format(startDate)}`;
    if (!event.allDay) {
      details += ` → ${dateFormatter.format(endDate)}`;
    }
    details += `\n📍 Calendar: ${calendarUsed}`;

    if (event.location) {
      details += `\n🗺️  Location: ${event.location}`;
    }

    if (event.notes) {
      const notesPreview =
        event.notes.length > 100 ? event.notes.slice(0, 100) + '...' : event.notes;
      details += `\n📝 Notes: ${notesPreview}`;
    }

    return details;
  }

  private buildEventsSummary(events: any[], days: number): string {
    const now = new Date();
    const end = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

    const dateRangeFormatter = new Intl.DateTimeFormat(undefined, {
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
      const start = new Date(event.startDate);
      const endDate = new Date(event.endDate);

      const dateFormatter = new Intl.DateTimeFormat(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      });

      const timeText = event.allDay
        ? `${dateFormatter.format(start)} — All day`
        : `${dateTimeFormatter.format(start)} → ${dateTimeFormatter.format(endDate)}`;

      const calendarLabel = event.calendar || 'Calendar';

      lines.push(`${index + 1}. **${event.title || 'Untitled event'}** (${calendarLabel})`);
      lines.push(`   ${timeText}`);

      if (event.location) {
        lines.push(`   📍 ${event.location}`);
      }

      if (event.notes) {
        const truncatedNotes =
          event.notes.length > 240 ? `${event.notes.slice(0, 240).trimEnd()}…` : event.notes;
        lines.push(`   📝 ${truncatedNotes}`);
      }

      lines.push('');
    });

    return lines.join('\n').trim();
  }
}
