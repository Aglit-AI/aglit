import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Create a new reminder list in Apple Reminders
 */
export class CreateReminderListTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_create_reminder_list';
  }

  get name(): string {
    return 'p1_app_create_reminder_list';
  }

  get displayName(): string {
    return 'Create Reminder List';
  }

  get description(): string {
    return 'Create a new reminder list in Apple Reminders';
  }

  get shortDescription(): string {
    return 'Create reminder list';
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
        list_name: {
          type: 'string',
          description: 'Name of the reminder list to create',
        },
      },
      required: ['list_name'],
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { list_name } = args;

      if (!list_name) {
        return this.formatErrorResult('List name is required');
      }

      const script = `
        tell application "Reminders"
          try
            set newList to make new list with properties {name:"${this.escapeAppleScriptString(list_name)}"}
            return "Reminder list created: " & name of newList
          on error errorMessage
            return "Error creating list: " & errorMessage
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
        return this.formatErrorResult(result.error || 'Failed to create reminder list');
      }

      return this.formatSuccessResult(`📋 **Reminder List Created**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [CreateReminderListTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to create reminder list');
    }
  }
}
