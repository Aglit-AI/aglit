import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Search for reminders by text or notes in Apple Reminders
 */
export class SearchRemindersTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_search_reminders';
  }

  get name(): string {
    return 'p1_app_search_reminders';
  }

  get displayName(): string {
    return 'Search Reminders';
  }

  get description(): string {
    return 'Search for reminders by text or notes in Apple Reminders';
  }

  get shortDescription(): string {
    return 'Search reminders';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    return 'Reminders';
  }

  get desktopAppleBundleId(): string | undefined {
    return 'com.apple.reminders';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string',
          description: 'Search query for reminder text or notes',
        },
        show_completed: {
          type: 'boolean',
          description: 'Include completed reminders in results (default: false)',
          default: false,
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 20)',
          default: 20,
          minimum: 1,
          maximum: 100,
        },
      },
      required: ['query'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { query, show_completed = false, limit = 20 } = args;

      if (!query || query.trim().length === 0) {
        return this.formatErrorResult('Search query is required');
      }

      const escapedQuery = this.escapeAppleScriptString(query);

      const script = `
        tell application "Reminders"
          set allReminders to reminders
          set searchResults to {}
          set resultCount to 0

          repeat with currentReminder in allReminders
            if resultCount >= ${limit} then exit repeat

            set reminderName to name of currentReminder
            set reminderBody to body of currentReminder
            set isCompleted to completed of currentReminder

            -- Filter based on showCompleted preference
            if ${show_completed} or (not isCompleted) then
              if (reminderName contains "${escapedQuery}") or (reminderBody contains "${escapedQuery}") then
                set resultCount to resultCount + 1
                set reminderList to name of list of currentReminder

                set statusIcon to ""
                if isCompleted then
                  set statusIcon to "✅ "
                else
                  set statusIcon to "⏰ "
                end if

                set reminderInfo to statusIcon & reminderName & " (List: " & reminderList & ")"

                -- Add due date if available
                try
                  set dueDate to due date of currentReminder
                  if dueDate is not missing value then
                    set reminderInfo to reminderInfo & " (Due: " & (dueDate as string) & ")"
                  end if
                end try

                set end of searchResults to reminderInfo
              end if
            end if
          end repeat

          if searchResults is {} then
            return "No reminders found matching: ${escapedQuery}"
          else
            return "Found " & (count of searchResults) & " reminders matching '${escapedQuery}':\\n" & (searchResults as string)
          end if
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to search reminders');
      }

      return this.formatSuccessResult(`🔍 **Search Results**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [SearchRemindersTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to search reminders');
    }
  }
}
