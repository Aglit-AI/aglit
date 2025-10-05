import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * List all calendars in Apple Calendar
 */
export class ListCalendarsTool extends BaseAppleTool {
  get id(): string {
    return 'list_calendars';
  }

  get name(): string {
    return 'List Calendars';
  }

  get description(): string {
    return 'List all available calendars in Apple Calendar with event counts';
  }

  get shortDescription(): string {
    return 'List calendars';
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
      properties: {}
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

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
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
        appName: 'Calendar'
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to list calendars');
      }

      return this.formatSuccessResult(`📅 **Available Calendars**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [ListCalendarsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list calendars');
    }
  }
}