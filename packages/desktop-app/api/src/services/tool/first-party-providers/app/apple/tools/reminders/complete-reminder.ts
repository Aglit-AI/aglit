import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Mark a reminder as completed in Apple Reminders
 */
export class CompleteReminderTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_complete_reminder';
  }

  get name(): string {
    return 'p1_app_complete_reminder';
  }

  get displayName(): string {
    return 'Complete Reminder';
  }

  get description(): string {
    return 'Mark a reminder as completed in Apple Reminders';
  }

  get shortDescription(): string {
    return 'Complete reminder';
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

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        reminder_name: {
          type: 'string',
          description: 'Name/title of the reminder to complete',
        },
        list_name: {
          type: 'string',
          description: 'Name of reminder list containing the reminder (default: Reminders)',
          default: 'Reminders',
        },
      },
      required: ['reminder_name'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { reminder_name, list_name = 'Reminders' } = args;

      if (!reminder_name) {
        return this.formatErrorResult('Reminder name is required');
      }

      const script = `
        tell application "Reminders"
          try
            set targetList to list "${this.escapeAppleScriptString(list_name)}"
            set remindersList to reminders of targetList
            set reminderFound to false

            repeat with currentReminder in remindersList
              if name of currentReminder is "${this.escapeAppleScriptString(reminder_name)}" then
                set reminderFound to true
                set completed of currentReminder to true
                return "Reminder completed: ${this.escapeAppleScriptString(reminder_name)}"
              end if
            end repeat

            if not reminderFound then
              return "Reminder not found: ${this.escapeAppleScriptString(reminder_name)} in list ${this.escapeAppleScriptString(list_name)}"
            end if
          on error errorMessage
            return "Error completing reminder: " & errorMessage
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
        return this.formatErrorResult(result.error || 'Failed to complete reminder');
      }

      return this.formatSuccessResult(`✅ **Reminder Completed**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [CompleteReminderTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to complete reminder');
    }
  }
}
