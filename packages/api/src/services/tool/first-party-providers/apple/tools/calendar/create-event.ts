import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';

/**
 * Create a new event in Apple Calendar
 */
export class CreateCalendarEventTool extends BaseAppleTool {
  get id(): string {
    return '1p_apple_create_calendar_event';
  }

  get name(): string {
    return '1p_apple_create_calendar_event';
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

  get requiredApp(): string | undefined {
    return "Calendar";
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
          description: 'Event title'
        },
        start_date: {
          type: 'string',
          description: 'Start date and time in format "YYYY-MM-DD HH:MM" or "YYYY-MM-DD"'
        },
        end_date: {
          type: 'string',
          description: 'End date and time in format "YYYY-MM-DD HH:MM" or "YYYY-MM-DD" (defaults to 1 hour after start)'
        },
        all_day: {
          type: 'boolean',
          description: 'Whether this is an all-day event (default: false)',
          default: false
        },
        location: {
          type: 'string',
          description: 'Event location'
        },
        description: {
          type: 'string',
          description: 'Event description/notes'
        },
        calendar_name: {
          type: 'string',
          description: 'Name of calendar to use (defaults to first available calendar if not specified)',
          default: ''
        },
        alarm_minutes: {
          type: 'number',
          description: 'Minutes before event to trigger alarm (e.g., 15 for 15 minutes before)',
          minimum: 0,
          maximum: 10080
        }
      },
      required: ['title', 'start_date']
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
        location,
        description,
        calendar_name = '',
        alarm_minutes
      } = args;

      if (!title || !start_date) {
        return this.formatErrorResult('Title and start_date are required');
      }

      // Parse dates
      const startDate = this.parseAndFormatDate(start_date);
      let endDate = '';

      if (end_date) {
        endDate = this.parseAndFormatDate(end_date);
      } else {
        // Default to 1 hour after start
        endDate = `set endDate to startDate + (1 * hours)`;
      }

      // Build calendar selection script
      const calendarScript = calendar_name
        ? `set targetCal to calendar "${this.escapeAppleScriptString(calendar_name)}"`
        : `set targetCal to calendar 1`;

      // Build the AppleScript
      const script = `
        tell application "Calendar"
          try
            ${calendarScript}
          on error
            -- Use first available calendar if specified calendar not found
            set targetCal to calendar 1
          end try

          -- Parse start date
          ${startDate}

          -- Parse end date
          ${endDate}

          -- Create the event
          set newEvent to make new event at targetCal with properties {¬
            summary:"${this.escapeAppleScriptString(title)}", ¬
            start date:startDate, ¬
            end date:endDate${all_day ? ', allday event:true' : ''}${location ? `, location:"${this.escapeAppleScriptString(location)}"` : ''}${description ? `, description:"${this.escapeAppleScriptString(description)}"` : ''}}

          ${alarm_minutes !== undefined ? `
          -- Add alarm
          make new display alarm at newEvent with properties {trigger interval:-${alarm_minutes}}
          ` : ''}

          return "Event created: " & summary of newEvent & " in calendar " & name of targetCal
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: 0, // No timeout
        appName: 'Calendar'
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to create calendar event');
      }

      return this.formatSuccessResult(`📅 **Calendar Event Created**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [CreateCalendarEventTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to create calendar event');
    }
  }

  /**
   * Parse date string and generate AppleScript code to create the date
   */
  private parseAndFormatDate(dateString: string): string {
    const date = new Date(dateString);

    if (isNaN(date.getTime())) {
      // If parsing fails, return script for tomorrow at 9am
      return `set startDate to (current date) + (1 * days)
set time of startDate to 9 * hours`;
    }

    // Extract date components
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const hours = date.getHours();
    const minutes = date.getMinutes();

    return `set startDate to current date
set year of startDate to ${year}
set month of startDate to ${month}
set day of startDate to ${day}
set time of startDate to (${hours} * hours) + (${minutes} * minutes)`;
  }
}
