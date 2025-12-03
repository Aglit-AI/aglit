import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { runEventKitCreate } from './eventkit-bridge';

/**
 * Create a new event in Apple Calendar
 */
export class CreateCalendarEventTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_create_calendar_event';
  }

  get name(): string {
    return 'p1_app_create_calendar_event';
  }

  get displayName(): string {
    return 'Create Calendar Event';
  }

  get description(): string {
    return 'Create a new event in Apple Calendar with start/end times, location, and notes';
  }

  get shortDescription(): string {
    return 'Create a calendar event';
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

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        title: {
          type: 'string',
          description: 'Event title',
        },
        start_date: {
          type: 'string',
          description: 'Start date and time in format "YYYY-MM-DD HH:MM" or "YYYY-MM-DD"',
        },
        end_date: {
          type: 'string',
          description:
            'End date and time in format "YYYY-MM-DD HH:MM" or "YYYY-MM-DD" (defaults to 1 hour after start)',
        },
        all_day: {
          type: 'boolean',
          description: 'Whether this is an all-day event (default: false)',
          default: false,
        },
        location: {
          type: 'string',
          description: 'Event location',
        },
        description: {
          type: 'string',
          description: 'Event description/notes',
        },
        calendar_name: {
          type: 'string',
          description:
            'Name of calendar to use (defaults to first available calendar if not specified)',
          default: '',
        },
        alarm_minutes: {
          type: 'number',
          description: 'Minutes before event to trigger alarm (e.g., 15 for 15 minutes before)',
          minimum: 0,
          maximum: 10080,
        },
      },
      required: ['title', 'start_date'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const {
        title,
        start_date,
        end_date,
        all_day = false,
        location = '',
        description = '',
        calendar_name,
        alarm_minutes,
      } = args;

      if (!title || !start_date) {
        return this.formatErrorResult('Title and start_date are required');
      }

      // Parse dates to ISO format
      const startIso = this.parseToIsoString(start_date);
      let endIso: string;

      if (end_date) {
        endIso = this.parseToIsoString(end_date);
      } else {
        // Default to 1 hour after start
        const startDate = new Date(startIso);
        startDate.setHours(startDate.getHours() + 1);
        endIso = startDate.toISOString();
      }

      // Create event via EventKit
      const result = await runEventKitCreate({
        title,
        startIso,
        endIso,
        calendar: calendar_name || undefined,
        allDay: all_day,
        location,
        notes: description,
        alarmMinutes: alarm_minutes,
      });

      if (result.error) {
        return this.formatErrorResult(`Failed to create calendar event: ${result.error}`);
      }

      if (!result.data) {
        return this.formatErrorResult('No data returned from EventKit');
      }

      const { event, calendar_used } = result.data;

      // Format the response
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
      details += `\n📍 Calendar: ${calendar_used}`;

      if (event.location) {
        details += `\n🗺️  Location: ${event.location}`;
      }

      if (event.notes) {
        const notesPreview =
          event.notes.length > 100 ? event.notes.slice(0, 100) + '...' : event.notes;
        details += `\n📝 Notes: ${notesPreview}`;
      }

      if (alarm_minutes) {
        details += `\n⏰ Reminder: ${alarm_minutes} minutes before`;
      }

      return this.formatSuccessResult(`📅 **Calendar Event Created**\n\n${details}`);
    } catch (error: any) {
      console.error(`❌ [CreateCalendarEventTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to create calendar event');
    }
  }

  /**
   * Parse date string to ISO format
   */
  private parseToIsoString(dateString: string): string {
    // Try to parse as ISO first
    let date = new Date(dateString);

    if (isNaN(date.getTime())) {
      // Try adding a T separator if format is "YYYY-MM-DD HH:MM"
      const withT = dateString.replace(' ', 'T');
      date = new Date(withT);
    }

    if (isNaN(date.getTime())) {
      throw new Error(`Invalid date format: ${dateString}. Use "YYYY-MM-DD HH:MM" or ISO format.`);
    }

    return date.toISOString();
  }
}
