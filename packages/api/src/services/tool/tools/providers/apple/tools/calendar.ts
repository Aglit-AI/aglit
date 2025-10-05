import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS, ERROR_MESSAGES } from '../constants';

/**
 * Tool for managing calendar events via macOS Calendar app
 */
export class CalendarTool extends BaseAppleTool {
  get id(): string {
    return 'calendar';
  }

  get name(): string {
    return 'Calendar';
  }

  get description(): string {
    return 'Create, read, and manage calendar events using the macOS Calendar app. Can create events with alarms and reminders.';
  }

  get shortDescription(): string {
    return 'Create and manage calendar events';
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
        action: {
          type: 'string',
          enum: ['create_event', 'list_events', 'search_events', 'delete_event', 'list_calendars'],
          description: 'Action to perform: create event, list events, search events, delete event, or list calendars'
        },
        title: {
          type: 'string',
          description: 'Event title (required for create_event action)'
        },
        start_date: {
          type: 'string',
          description: 'Start date and time in format "YYYY-MM-DD HH:MM" or "YYYY-MM-DD" (required for create_event action)'
        },
        end_date: {
          type: 'string',
          description: 'End date and time in format "YYYY-MM-DD HH:MM" or "YYYY-MM-DD" (optional for create_event, defaults to 1 hour after start)'
        },
        all_day: {
          type: 'boolean',
          description: 'Whether this is an all-day event (default: false)',
          default: false
        },
        location: {
          type: 'string',
          description: 'Event location (optional for create_event)'
        },
        description: {
          type: 'string',
          description: 'Event description/notes (optional for create_event)'
        },
        calendar_name: {
          type: 'string',
          description: 'Name of calendar to use (optional, default: Calendar)',
          default: 'Calendar'
        },
        alarm_minutes: {
          type: 'number',
          description: 'Minutes before event to trigger alarm (optional, e.g., 15 for 15 minutes before)',
          minimum: 0,
          maximum: 10080
        },
        query: {
          type: 'string',
          description: 'Search query for event title, location, or description (required for search_events)'
        },
        date_range: {
          type: 'string',
          description: 'Date range for listing/searching events: "today", "this_week", "this_month", or "YYYY-MM-DD to YYYY-MM-DD" (default: "this_week")',
          default: 'this_week'
        },
        event_title: {
          type: 'string',
          description: 'Title of the event to delete (required for delete_event action)'
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 20)',
          default: 20,
          minimum: 1,
          maximum: 100
        }
      },
      required: ['action']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const {
        action,
        title,
        start_date,
        end_date,
        all_day = false,
        location,
        description,
        calendar_name = 'Calendar',
        alarm_minutes,
        query,
        date_range = 'this_week',
        event_title,
        limit = 20
      } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'create_event':
          return await this.createEvent(title, start_date, end_date, all_day, location, description, calendar_name, alarm_minutes);
        case 'list_events':
          return await this.listEvents(calendar_name, date_range, limit);
        case 'search_events':
          return await this.searchEvents(query, date_range, limit);
        case 'delete_event':
          return await this.deleteEvent(event_title, calendar_name);
        case 'list_calendars':
          return await this.listCalendars();
        default:
          return this.formatErrorResult(`Unknown action: ${action}`);
      }

    } catch (error: any) {
      console.error(`❌ [CalendarTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to execute calendar operation');
    }
  }

  private async createEvent(
    title: string,
    startDate: string,
    endDate?: string,
    allDay: boolean = false,
    location?: string,
    description?: string,
    calendarName: string = 'Calendar',
    alarmMinutes?: number
  ): Promise<CallToolResult> {
    if (!title || !startDate) {
      return this.formatErrorResult('Title and start_date are required for create_event action');
    }

    const script = `
      tell application "Calendar"
        try
          set targetCalendar to calendar "${this.escapeAppleScriptString(calendarName)}"
        on error
          -- Use default calendar if specified calendar doesn't exist
          set targetCalendar to calendar 1
        end try

        set eventStartDate to date "${this.escapeAppleScriptString(startDate)}"

        ${endDate ?
          `set eventEndDate to date "${this.escapeAppleScriptString(endDate)}"` :
          `set eventEndDate to eventStartDate + (1 * hours)`
        }

        set newEvent to make new event in targetCalendar with properties {
          summary:"${this.escapeAppleScriptString(title)}",
          start date:eventStartDate,
          end date:eventEndDate,
          allday event:${allDay}
          ${location ? `, location:"${this.escapeAppleScriptString(location)}"` : ''}
          ${description ? `, description:"${this.escapeAppleScriptString(description)}"` : ''}
        }

        ${alarmMinutes ? `
        tell newEvent
          make new sound alarm with properties {trigger interval:-${alarmMinutes}}
        end tell
        ` : ''}

        return "Event created: " & summary of newEvent & " on " & (start date of newEvent as string)
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to create event');
    }

    return this.formatSuccessResult(`📅 **Event Created**\n\n${result.output}`);
  }

  private async listEvents(calendarName: string, dateRange: string, limit: number): Promise<CallToolResult> {
    const dateFilter = this.getDateRangeScript(dateRange);

    const script = `
      tell application "Calendar"
        try
          set targetCalendar to calendar "${this.escapeAppleScriptString(calendarName)}"
          ${dateFilter.startDate}
          ${dateFilter.endDate}

          set eventsList to events of targetCalendar whose start date ≥ startDate and start date ≤ endDate
          set eventsCount to count of eventsList

          if eventsCount is 0 then
            return "No events found in ${this.escapeAppleScriptString(calendarName)} for ${this.escapeAppleScriptString(dateRange)}"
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
          return "Error: Could not access calendar '" & "${calendarName}" & "' - " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to list events');
    }

    return this.formatSuccessResult(`📅 **Events in ${calendarName}**\n\n${result.output}`);
  }

  private async searchEvents(query: string, dateRange: string, limit: number): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Search query is required for search_events action');
    }

    const dateFilter = this.getDateRangeScript(dateRange);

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

          if (eventTitle contains "${query}") or (eventLocation contains "${query}") or (eventDescription contains "${query}") then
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
          return "No events found matching: ${query}"
        else
          return "Found " & (count of searchResults) & " events matching '${query}':\\n" & (searchResults as string)
        end if
      end tell
    `;

    const context: AppleScriptContext = {
      script: script.replace(/\${query}/g, this.escapeAppleScriptString(query)),
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to search events');
    }

    return this.formatSuccessResult(`🔍 **Search Results**\n\n${result.output}`);
  }

  private async deleteEvent(eventTitle: string, calendarName: string): Promise<CallToolResult> {
    if (!eventTitle) {
      return this.formatErrorResult('Event title is required for delete_event action');
    }

    const script = `
      tell application "Calendar"
        try
          set targetCalendar to calendar "${this.escapeAppleScriptString(calendarName)}"
          set eventsList to events of targetCalendar
          set eventFound to false

          repeat with currentEvent in eventsList
            if summary of currentEvent is "${this.escapeAppleScriptString(eventTitle)}" then
              set eventFound to true
              delete currentEvent
              return "Event deleted: ${this.escapeAppleScriptString(eventTitle)}"
            end if
          end repeat

          if not eventFound then
            return "Event not found: ${this.escapeAppleScriptString(eventTitle)} in calendar ${this.escapeAppleScriptString(calendarName)}"
          end if
        on error errorMessage
          return "Error deleting event: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to delete event');
    }

    return this.formatSuccessResult(`🗑️ **Event Deleted**\n\n${result.output}`);
  }

  private async listCalendars(): Promise<CallToolResult> {
    const script = `
      tell application "Calendar"
        set calendarsList to calendars
        set calendarsCount to count of calendarsList

        if calendarsCount is 0 then
          return "No calendars found"
        end if

        set resultList to {}

        repeat with i from 1 to calendarsCount
          set currentCalendar to item i of calendarsList
          set calendarName to name of currentCalendar
          set eventsCount to count of events of currentCalendar

          set calendarInfo to (i as string) & ". " & calendarName & " (" & eventsCount & " events)"
          set end of resultList to calendarInfo
        end repeat

        return "📅 Available calendars (" & calendarsCount & " total):\\n" & (resultList as string)
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to list calendars');
    }

    return this.formatSuccessResult(`📅 **Available Calendars**\n\n${result.output}`);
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