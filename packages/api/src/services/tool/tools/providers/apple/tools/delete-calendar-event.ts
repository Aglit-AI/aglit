import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Delete a calendar event from Apple Calendar
 */
export class DeleteCalendarEventTool extends BaseAppleTool {
  get id(): string {
    return 'delete_calendar_event';
  }

  get name(): string {
    return 'Delete Calendar Event';
  }

  get description(): string {
    return 'Delete a calendar event from Apple Calendar';
  }

  get shortDescription(): string {
    return 'Delete calendar event';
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
        event_title: {
          type: 'string',
          description: 'Title of the event to delete'
        },
        calendar_name: {
          type: 'string',
          description: 'Name of calendar containing the event (default: Calendar)',
          default: 'Calendar'
        }
      },
      required: ['event_title']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { event_title, calendar_name = 'Calendar' } = args;

      if (!event_title) {
        return this.formatErrorResult('Event title is required');
      }

      const script = `
        tell application "Calendar"
          try
            set targetCalendar to calendar "${this.escapeAppleScriptString(calendar_name)}"
            set eventsList to events of targetCalendar
            set eventFound to false

            repeat with currentEvent in eventsList
              if summary of currentEvent is "${this.escapeAppleScriptString(event_title)}" then
                set eventFound to true
                delete currentEvent
                return "Event deleted: ${this.escapeAppleScriptString(event_title)}"
              end if
            end repeat

            if not eventFound then
              return "Event not found: ${this.escapeAppleScriptString(event_title)} in calendar ${this.escapeAppleScriptString(calendar_name)}"
            end if
          on error errorMessage
            return "Error deleting event: " & errorMessage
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
        return this.formatErrorResult(result.error || 'Failed to delete event');
      }

      return this.formatSuccessResult(`🗑️ **Event Deleted**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [DeleteCalendarEventTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to delete calendar event');
    }
  }
}