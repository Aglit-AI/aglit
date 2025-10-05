import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';

/**
 * Search for calendar events across all calendars
 */
export class SearchCalendarEventsTool extends BaseAppleTool {
  get id(): string {
    return 'search_calendar_events';
  }

  get name(): string {
    return 'Search Calendar Events';
  }

  get description(): string {
    return 'Search for calendar events by title, date range, or calendar name. Returns matching events with details.';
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
          description: 'Search query to match against event titles'
        },
        calendar_name: {
          type: 'string',
          description: 'Optional calendar name to search within (searches all calendars if not specified)'
        },
        start_date: {
          type: 'string',
          description: 'Optional start date for date range search (format: YYYY-MM-DD)'
        },
        end_date: {
          type: 'string',
          description: 'Optional end date for date range search (format: YYYY-MM-DD)'
        },
        limit: {
          type: 'number',
          description: 'Maximum number of events to return (default: 50)',
          default: 50
        }
      },
      required: []
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { query = '', calendar_name = '', start_date, end_date, limit = 50 } = args;

      // Build calendar selection
      const calendarScript = calendar_name
        ? `set calendarsToSearch to {calendar "${this.escapeAppleScriptString(calendar_name)}"}`
        : `set calendarsToSearch to every calendar`;

      // Build date range filter
      let dateFilter = '';
      if (start_date || end_date) {
        const startDateScript = start_date ? this.parseAndFormatDate(start_date, 'searchStart') : '';
        const endDateScript = end_date ? this.parseAndFormatDate(end_date, 'searchEnd') : '';

        if (start_date && end_date) {
          dateFilter = `
            ${startDateScript}
            ${endDateScript}
            set matchingEvents to (events of cal whose start date >= searchStart and start date <= searchEnd)
          `;
        } else if (start_date) {
          dateFilter = `
            ${startDateScript}
            set matchingEvents to (events of cal whose start date >= searchStart)
          `;
        } else {
          dateFilter = `
            ${endDateScript}
            set matchingEvents to (events of cal whose start date <= searchEnd)
          `;
        }
      } else {
        dateFilter = `set matchingEvents to events of cal`;
      }

      const script = `
        tell application "Calendar"
          ${calendarScript}

          set allResults to {}
          set resultCount to 0

          repeat with cal in calendarsToSearch
            ${dateFilter}

            repeat with evt in matchingEvents
              set eventTitle to summary of evt

              -- Filter by query if provided
              ${query ? `
              if eventTitle contains "${this.escapeAppleScriptString(query)}" then
              ` : ''}
                set startDate to start date of evt
                set endDate to end date of evt
                set eventLoc to ""
                if location of evt is not missing value then
                  set eventLoc to location of evt
                end if

                set eventDesc to ""
                if description of evt is not missing value then
                  set eventDesc to description of evt
                end if

                set eventInfo to "📅 " & eventTitle & linefeed
                set eventInfo to eventInfo & "Calendar: " & name of cal & linefeed
                set eventInfo to eventInfo & "Start: " & (startDate as string) & linefeed
                set eventInfo to eventInfo & "End: " & (endDate as string) & linefeed
                if eventLoc is not "" then
                  set eventInfo to eventInfo & "Location: " & eventLoc & linefeed
                end if
                if eventDesc is not "" then
                  set eventInfo to eventInfo & "Description: " & eventDesc & linefeed
                end if

                set end of allResults to eventInfo
                set resultCount to resultCount + 1

                if resultCount >= ${limit} then
                  exit repeat
                end if
              ${query ? 'end if' : ''}
            end repeat

            if resultCount >= ${limit} then
              exit repeat
            end if
          end repeat

          if resultCount is 0 then
            return "No events found matching the criteria."
          else
            set AppleScript's text item delimiters to linefeed & "---" & linefeed
            set resultText to allResults as text
            set AppleScript's text item delimiters to ""
            return "Found " & resultCount & " event(s):" & linefeed & linefeed & resultText
          end if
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
        return this.formatErrorResult(result.error || 'Failed to search calendar events');
      }

      return this.formatSuccessResult(`🔍 **Calendar Search Results**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [SearchCalendarEventsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to search calendar events');
    }
  }

  /**
   * Parse date string and generate AppleScript code to create the date
   */
  private parseAndFormatDate(dateString: string, varName: string = 'parsedDate'): string {
    const date = new Date(dateString);

    if (isNaN(date.getTime())) {
      return `set ${varName} to current date`;
    }

    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();

    return `set ${varName} to current date
set year of ${varName} to ${year}
set month of ${varName} to ${month}
set day of ${varName} to ${day}
set time of ${varName} to 0`;
  }
}
