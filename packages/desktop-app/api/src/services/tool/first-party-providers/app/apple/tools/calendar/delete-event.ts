import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';

/**
 * Delete a calendar event from Apple Calendar
 */
export class DeleteCalendarEventTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_delete_calendar_event';
  }

  get name(): string {
    return 'p1_app_delete_calendar_event';
  }

  get displayName(): string {
    return 'Delete Calendar Event';
  }

  get description(): string {
    return 'Delete a calendar event by title and optionally calendar name';
  }

  get shortDescription(): string {
    return 'Delete a calendar event';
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
        event_title: {
          type: 'string',
          description: 'Title of the event to delete',
        },
        calendar_name: {
          type: 'string',
          description:
            'Name of calendar containing the event (optional, searches all calendars if not specified)',
          default: '',
        },
      },
      required: ['event_title'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { event_title, calendar_name = '' } = args;

      if (!event_title) {
        return this.formatErrorResult('event_title is required');
      }

      // Build calendar selection script
      const calendarScript = calendar_name
        ? `set calendarsToSearch to {calendar "${this.escapeAppleScriptString(calendar_name)}"}`
        : `set calendarsToSearch to every calendar`;

      const script = `
        tell application "Calendar"
          ${calendarScript}

          set deletedCount to 0
          set deletedEventNames to {}

          repeat with cal in calendarsToSearch
            set matchingEvents to (events of cal whose summary is "${this.escapeAppleScriptString(event_title)}")
            repeat with evt in matchingEvents
              set eventInfo to summary of evt & " on " & (start date of evt as string)
              delete evt
              set deletedCount to deletedCount + 1
              set end of deletedEventNames to eventInfo
            end repeat
          end repeat

          if deletedCount is 0 then
            return "No events found with title: ${this.escapeAppleScriptString(event_title)}"
          else
            set AppleScript's text item delimiters to linefeed
            set eventList to deletedEventNames as text
            set AppleScript's text item delimiters to ""
            return "Deleted " & deletedCount & " event(s):" & linefeed & eventList
          end if
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: 0, // No timeout
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to delete calendar event');
      }

      return this.formatSuccessResult(`🗑️ **Calendar Event Deleted**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [DeleteCalendarEventTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to delete calendar event');
    }
  }
}
