import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Search for calendar events in Apple Calendar
 */
export class SearchCalendarEventsTool extends BaseAppleTool {
  get id(): string {
    return 'search_calendar_events';
  }

  get name(): string {
    return 'Search Calendar Events';
  }

  get description(): string {
    return 'Search for calendar events by title, location, or description in Apple Calendar';
  }

  get shortDescription(): string {
    return 'Search calendar events';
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
        query: {
          type: 'string',
          description: 'Search query for event title, location, or description'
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
      },
      required: ['query']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { query, date_range = 'this_week', limit = 20 } = args;

      if (!query || query.trim().length === 0) {
        return this.formatErrorResult('Search query is required');
      }

      const dateFilter = this.getDateRangeScript(date_range);
      const escapedQuery = this.escapeAppleScriptString(query);

      const script = `
        tell application "Calendar"
          ${dateFilter.startDate}
          ${dateFilter.endDate}

          set allEvents to events whose start date ≥ startDate and start date ≤ endDate
          set searchResults to {}
          set resultCount to 0

          repeat with currentEvent in allEvents
            if resultCount >= ${limit} then exit repeat

            set eventTitle to summary of currentEvent
            set eventLocation to ""
            set eventDescription to ""

            try
              set eventLocation to location of currentEvent
              if eventLocation is missing value then set eventLocation to ""
            end try

            try
              set eventDescription to description of currentEvent
              if eventDescription is missing value then set eventDescription to ""
            end try

            if (eventTitle contains "${escapedQuery}") or (eventLocation contains "${escapedQuery}") or (eventDescription contains "${escapedQuery}") then
              set resultCount to resultCount + 1
              set eventStart to start date of currentEvent
              set eventCalendar to name of calendar of currentEvent
              set isAllDay to allday event of currentEvent

              set timeInfo to ""
              if isAllDay then
                set timeInfo to " [All Day]"
              else
                set timeInfo to " (" & (eventStart as string) & ")"
              end if

              set eventInfo to "📅 " & eventTitle & timeInfo & " (Calendar: " & eventCalendar & ")"

              if eventLocation is not "" then
                set eventInfo to eventInfo & " @ " & eventLocation
              end if

              set end of searchResults to eventInfo
            end if
          end repeat

          if searchResults is {} then
            return "No events found matching: ${escapedQuery}"
          else
            return "Found " & (count of searchResults) & " events matching '${escapedQuery}':\\n" & (searchResults as string)
          end if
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
        return this.formatErrorResult(result.error || 'Failed to search events');
      }

      return this.formatSuccessResult(`🔍 **Search Results**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [SearchCalendarEventsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to search calendar events');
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