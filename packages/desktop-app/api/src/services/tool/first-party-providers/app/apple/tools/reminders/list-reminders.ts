import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * List reminders from a specific list in Apple Reminders
 */
export class ListRemindersTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_list_reminders';
  }

  get name(): string {
    return 'p1_app_list_reminders';
  }

  get displayName(): string {
    return 'List Reminders';
  }

  get description(): string {
    return 'List reminders from a specific list in Apple Reminders';
  }

  get shortDescription(): string {
    return 'List reminders';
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
        list_name: {
          type: 'string',
          description: 'Name of reminder list to list from (default: Reminders)',
          default: 'Reminders',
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
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { list_name = 'Reminders', show_completed = false, limit = 20 } = args;

      const script = `
        tell application "Reminders"
          try
            set targetList to list "${this.escapeAppleScriptString(list_name)}"
            set remindersList to reminders of targetList
            set remindersCount to count of remindersList

            if remindersCount is 0 then
              return "No reminders found in list: ${this.escapeAppleScriptString(list_name)}"
            end if

            set resultList to {}
            set maxReminders to ${limit}
            if remindersCount < maxReminders then set maxReminders to remindersCount
            set count to 0

            repeat with i from 1 to remindersCount
              if count >= maxReminders then exit repeat

              set currentReminder to item i of remindersList
              set isCompleted to completed of currentReminder

              -- Filter based on showCompleted preference
              if ${show_completed} or (not isCompleted) then
                set count to count + 1
                set reminderName to name of currentReminder
                set reminderPriority to priority of currentReminder

                set statusIcon to ""
                if isCompleted then
                  set statusIcon to "✅ "
                else
                  set statusIcon to "⏰ "
                end if

                set priorityText to ""
                if reminderPriority > 0 then
                  if reminderPriority >= 9 then
                    set priorityText to " [HIGH]"
                  else if reminderPriority >= 5 then
                    set priorityText to " [MEDIUM]"
                  else
                    set priorityText to " [LOW]"
                  end if
                end if

                set reminderInfo to statusIcon & reminderName & priorityText

                -- Add due date if available
                try
                  set dueDate to due date of currentReminder
                  if dueDate is not missing value then
                    set reminderInfo to reminderInfo & " (Due: " & (dueDate as string) & ")"
                  end if
                end try

                set end of resultList to reminderInfo
              end if
            end repeat

            return "⏰ " & "${list_name}" & " list (" & remindersCount & " total reminders, showing " & count & "):\\n" & (resultList as string)
          on error errorMessage
            return "Error: Could not access list '" & "${list_name}" & "' - " & errorMessage
          end try
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT,
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to list reminders');
      }

      return this.formatSuccessResult(`⏰ **Reminders in ${list_name}**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [ListRemindersTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to list reminders');
    }
  }
}
