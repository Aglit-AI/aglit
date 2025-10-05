import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Create a new calendar event in Apple Calendar
 */
export class CreateCalendarEventTool extends BaseAppleTool {
  get id(): string {
    return 'create_calendar_event';
  }

  get name(): string {
    return 'Create Calendar Event';
  }

  get description(): string {
    return 'Create a new calendar event in Apple Calendar with optional location, description, and alarm';
  }

  get shortDescription(): string {
    return 'Create calendar event';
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
          description: 'Name of calendar to use (default: Calendar)',
          default: 'Calendar'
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
        calendar_name = 'Calendar',
        alarm_minutes
      } = args;

      if (!title || !start_date) {
        return this.formatErrorResult('Title and start_date are required');
      }

      const script = `
        tell application "Calendar"
          try
            set targetCalendar to calendar "${this.escapeAppleScriptString(calendar_name)}"
          on error
            -- Use default calendar if specified calendar doesn't exist
            set targetCalendar to calendar 1
          end try

          set eventStartDate to date "${this.escapeAppleScriptString(start_date)}"

          ${end_date ?
            `set eventEndDate to date "${this.escapeAppleScriptString(end_date)}"` :
            `set eventEndDate to eventStartDate + (1 * hours)`
          }

          set newEvent to make new event in targetCalendar with properties {
            summary:"${this.escapeAppleScriptString(title)}",
            start date:eventStartDate,
            end date:eventEndDate,
            allday event:${all_day}
            ${location ? `, location:"${this.escapeAppleScriptString(location)}"` : ''}
            ${description ? `, description:"${this.escapeAppleScriptString(description)}"` : ''}
          }

          ${alarm_minutes ? `
          tell newEvent
            make new sound alarm with properties {trigger interval:-${alarm_minutes}}
          end tell
          ` : ''}

          return "Event created: " & summary of newEvent & " on " & (start date of newEvent as string)
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
        appName: 'Calendar'
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to create event');
      }

      return this.formatSuccessResult(`📅 **Event Created**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [CreateCalendarEventTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to create calendar event');
    }
  }
}