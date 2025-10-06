import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';

/**
 * List all available calendars in Apple Calendar
 */
export class ListCalendarsTool extends BaseAppleTool {
  get id(): string {
    return '1p_apple_list_calendars';
  }

  get name(): string {
    return '1p_apple_list_calendars';
  }

  get description(): string {
    return 'List all available calendars in Apple Calendar with event counts';
  }

  get shortDescription(): string {
    return 'List all calendars';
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
      properties: {},
      required: []
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const script = `
        tell application "Calendar"
          set calendarList to {}
          set calendarNames to name of every calendar
          set calendarIndex to 1

          repeat with calName in calendarNames
            set targetCal to calendar calName
            set eventCount to count of (events of targetCal)
            set end of calendarList to (calendarIndex & ". " & calName & " (" & eventCount & " events)")
            set calendarIndex to calendarIndex + 1
          end repeat

          set AppleScript's text item delimiters to linefeed
          set resultText to calendarList as text
          set AppleScript's text item delimiters to ""

          return resultText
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
        return this.formatErrorResult(result.error || 'Failed to list calendars');
      }

      const calendars = (result.output || '').trim().split('\n');
      const totalCount = calendars.length;

      return this.formatSuccessResult(`📅 **Available Calendars**\n\n📅 Available calendars (${totalCount} total):\n${calendars.join('\n')}\n\n**Tip:** Use export_calendars tool to export calendars to .ics files, then search with Glob and Read tools.`);
    } catch (error: any) {
      console.error(`❌ [ListCalendarsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list calendars');
    }
  }
}
