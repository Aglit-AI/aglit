import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * List all reminder lists in Apple Reminders
 */
export class ListReminderListsTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_list_reminder_lists';
  }

  get name(): string {
    return 'p1_app_list_reminder_lists';
  }

  get displayName(): string {
    return 'List Reminder Lists';
  }

  get description(): string {
    return 'List all available reminder lists in Apple Reminders with counts';
  }

  get shortDescription(): string {
    return 'List reminder lists';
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
      properties: {},
    };
  }

  async execute(_args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const script = `
        tell application "Reminders"
          set listsList to lists
          set listsCount to count of listsList

          if listsCount is 0 then
            return "No reminder lists found"
          end if

          set resultList to {}

          repeat with i from 1 to listsCount
            try
              set currentList to item i of listsList
              set listName to name of currentList

              try
                set allReminders to reminders of currentList
                set remindersCount to count of allReminders
                set completedCount to 0

                repeat with aReminder in allReminders
                  if completed of aReminder is true then
                    set completedCount to completedCount + 1
                  end if
                end repeat

                set pendingCount to remindersCount - completedCount
                set listInfo to (i as string) & ". " & listName & " (" & pendingCount & " pending, " & completedCount & " completed)"
              on error errMsg
                -- If counting fails, just show the list name
                set listInfo to (i as string) & ". " & listName & " (unable to count reminders)"
              end try

              set end of resultList to listInfo
            on error errMsg
              -- Skip lists that can't be accessed
              set end of resultList to (i as string) & ". [Error accessing list]"
            end try
          end repeat

          return "📋 Available reminder lists (" & listsCount & " total):\\n" & (resultList as string)
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to list reminder lists');
      }

      return this.formatSuccessResult(`📋 **Available Reminder Lists**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [ListReminderListsTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list reminder lists');
    }
  }
}
