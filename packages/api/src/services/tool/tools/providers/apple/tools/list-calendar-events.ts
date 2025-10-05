import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * List calendar events from Apple Calendar
 */
export class ListCalendarEventsTool extends BaseAppleTool {
  get id(): string {
    return 'list_calendar_events';
  }

  get name(): string {
    return 'List Calendar Events';
  }

  get description(): string {
    return 'List calendar events from Apple Calendar with date range filtering';
  }

  get shortDescription(): string {
    return 'List calendar events';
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
        calendar_name: {
          type: 'string',
          description: 'Name of calendar to list from (default: Calendar)',
          default: 'Calendar'
        },
        date_range: {
          type: 'string',
          description: 'Date range: "today", "this_week", "this_month", or "YYYY-MM-DD to YYYY-MM-DD" (default: "this_week")',
          default: 'this_week'
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 20)',
          default: 20,
          minimum: 1,
          maximum: 100
        }
      }
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { calendar_name = 'Calendar', date_range = 'this_week', limit = 20 } = args;

      const dateFilter = this.getDateRangeScript(date_range);

      const script = `
        tell application "Calendar"
          try
            set targetCalendar to calendar "${this.escapeAppleScriptString(calendar_name)}"
            ${dateFilter.startDate}
            ${dateFilter.endDate}

            set eventsList to events of targetCalendar whose start date ≥ startDate and start date ≤ endDate
            set eventsCount to count of eventsList

            if eventsCount is 0 then
              return "No events found in ${this.escapeAppleScriptString(calendar_name)} for ${this.escapeAppleScriptString(date_range)}"
            end if

            set resultList to {}
            set maxEvents to ${limit}
            if eventsCount < maxEvents then set maxEvents to eventsCount

            repeat with i from 1 to maxEvents
              set currentEvent to item i of eventsList
              set eventTitle to summary of currentEvent
              set eventStart to start date of currentEvent
              set eventEnd to end date of currentEvent
              set isAllDay to allday event of currentEvent

              set timeInfo to ""
              if isAllDay then
                set timeInfo to " [All Day]"
              else
                set timeInfo to " (" & (eventStart as string) & " - " & (eventEnd as string) & ")"
              end if

              set eventInfo to "📅 " & eventTitle & timeInfo

              -- Add location if available
              try
                set eventLocation to location of currentEvent
                if eventLocation is not missing value and eventLocation is not "" then
                  set eventInfo to eventInfo & " @ " & eventLocation
                end if
              end try

              set end of resultList to eventInfo
            end repeat

            return "📅 Events in " & name of targetCalendar & " (" & eventsCount & " total, showing " & maxEvents & "):\\n" & (resultList as string)
          on error errorMessage
            return "Error: Could not access calendar '" & "${calendar_name}" & "' - " & errorMessage
          end try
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
        return this.formatErrorResult(result.error || 'Failed to list events');
      }

      return this.formatSuccessResult(`📅 **Events in ${calendar_name}**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [ListCalendarEventsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list calendar events');
    }
  }

  private getDateRangeScript(dateRange: string): { startDate: string; endDate: string } {
    switch (dateRange) {
      case 'today':
        return {
          startDate: 'set startDate to (current date) - (time to GMT) - ((time of (current date)) - time to GMT)',
          endDate: 'set endDate to startDate + (1 * days) - 1'
        };
      case 'this_week':
        return {
          startDate: 'set startDate to (current date) - ((weekday of (current date)) - 1) * days - (time to GMT) - ((time of (current date)) - time to GMT)',
          endDate: 'set endDate to startDate + (7 * days) - 1'
        };
      case 'this_month':
        return {
          startDate: 'set startDate to (current date) - ((day of (current date)) - 1) * days - (time to GMT) - ((time of (current date)) - time to GMT)',
          endDate: 'set endDate to startDate + (31 * days) - 1'
        };
      default:
        // Assume custom date range format "YYYY-MM-DD to YYYY-MM-DD"
        if (dateRange.includes(' to ')) {
          const [start, end] = dateRange.split(' to ');
          return {
            startDate: `set startDate to date "${this.escapeAppleScriptString(start)}"`,
            endDate: `set endDate to date "${this.escapeAppleScriptString(end)} 23:59:59"`
          };
        }
        // Default to this week
        return {
          startDate: 'set startDate to (current date) - ((weekday of (current date)) - 1) * days - (time to GMT) - ((time of (current date)) - time to GMT)',
          endDate: 'set endDate to startDate + (7 * days) - 1'
        };
    }
  }
}