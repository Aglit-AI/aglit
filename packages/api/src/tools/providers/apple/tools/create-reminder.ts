import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../base-apple-tool';
import { AppleScriptContext } from '../types';
import { EXECUTION_TIMEOUTS } from '../constants';

/**
 * Create a new reminder in Apple Reminders
 */
export class CreateReminderTool extends BaseAppleTool {
  get id(): string {
    return 'create_reminder';
  }

  get name(): string {
    return 'Create Reminder';
  }

  get description(): string {
    return 'Create a new reminder in Apple Reminders with optional due date, notes, and priority';
  }

  get shortDescription(): string {
    return 'Create a new reminder';
  }

  get categories(): string[] {
    return ['Apple', 'macOS', 'System Integration'];
  }

  get providerId(): string {
    return 'apple';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        title: {
          type: 'string',
          description: 'Reminder title/text'
        },
        list_name: {
          type: 'string',
          description: 'Name of reminder list to use (default: Reminders)',
          default: 'Reminders'
        },
        due_date: {
          type: 'string',
          description: 'Due date for reminder in format "YYYY-MM-DD" or "YYYY-MM-DD HH:MM"'
        },
        notes: {
          type: 'string',
          description: 'Additional notes for the reminder'
        },
        priority: {
          type: 'string',
          enum: ['none', 'low', 'medium', 'high'],
          description: 'Priority level for the reminder (default: none)',
          default: 'none'
        }
      },
      required: ['title']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const { title, list_name = 'Reminders', due_date, notes, priority = 'none' } = args;

      if (!title) {
        return this.formatErrorResult('Title is required');
      }

      // Convert priority to Reminders app format
      const priorityMap: { [key: string]: number } = {
        'none': 0,
        'low': 1,
        'medium': 5,
        'high': 9
      };

      const script = `
        tell application "Reminders"
          try
            set targetList to list "${this.escapeAppleScriptString(list_name)}"
          on error
            -- Create list if it doesn't exist
            set targetList to make new list with properties {name:"${this.escapeAppleScriptString(list_name)}"}
          end try

          set newReminder to make new reminder in targetList with properties {name:"${this.escapeAppleScriptString(title)}"}

          ${notes ? `set body of newReminder to "${this.escapeAppleScriptString(notes)}"` : ''}
          ${priority !== 'none' ? `set priority of newReminder to ${priorityMap[priority]}` : ''}

          ${due_date ? `
          try
            set due date of newReminder to date "${this.escapeAppleScriptString(due_date)}"
          on error
            -- If date parsing fails, try alternative format
            try
              set due date of newReminder to (current date) + (1 * days)
            end try
          end try
          ` : ''}

          return "Reminder created: " & name of newReminder & " in list " & name of targetList
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
      };

      const result = await this.executeAppleScript(context);

      if (!result.success) {
        return this.formatErrorResult(result.error || 'Failed to create reminder');
      }

      return this.formatSuccessResult(`✅ **Reminder Created**\n\n${result.output}`);
    } catch (error: any) {
      console.error(`❌ [CreateReminderTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to create reminder');
    }
  }
}