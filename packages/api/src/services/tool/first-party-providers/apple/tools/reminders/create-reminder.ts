import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS } from '../../constants';

/**
 * Create a new reminder in Apple Reminders
 */
export class CreateReminderTool extends BaseAppleTool {
  get id(): string {
    return '1p_apple_create_reminder';
  }

  get name(): string {
    return '1p_apple_create_reminder';
  }

  get description(): string {
    return 'Create a new reminder in Apple Reminders with optional due date, notes, and priority';
  }

  get shortDescription(): string {
    return 'Create a new reminder';
  }

  get categories(): string[] {
    return ['Apple'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredApp(): string | undefined {
    return "Reminders";
  }

  get autoExecute(): boolean {
    return false; // Write operation requires user approval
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

      // Parse and format the due date for AppleScript
      let dueDateScript = '';
      if (due_date) {
        const parsedDate = this.parseAndFormatDate(due_date);
        dueDateScript = `
          try
            ${parsedDate}
            set due date of newReminder to parsedDueDate
          on error errMsg
            log "Date parsing error: " & errMsg
          end try
        `;
      }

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

          ${dueDateScript}

          return "Reminder created: " & name of newReminder & " in list " & name of targetList
        end tell
      `;

      const context: AppleScriptContext = {
        script,
        returnType: 'string',
        timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
        // Don't specify appName - AppleScript will launch Reminders automatically and faster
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

  /**
   * Parse date string and generate AppleScript code to create the date
   */
  private parseAndFormatDate(dateString: string): string {
    // Parse the input date
    const date = new Date(dateString);

    if (isNaN(date.getTime())) {
      // If parsing fails, return script for tomorrow at 9am
      return `set parsedDueDate to (current date) + (1 * days)
set time of parsedDueDate to 9 * hours`;
    }

    // Extract date components
    const year = date.getFullYear();
    const month = date.getMonth() + 1; // JavaScript months are 0-indexed
    const day = date.getDate();
    const hours = date.getHours();
    const minutes = date.getMinutes();

    // Generate AppleScript to construct the date
    // AppleScript months: 1=January, 2=February, etc.
    return `set parsedDueDate to current date
set year of parsedDueDate to ${year}
set month of parsedDueDate to ${month}
set day of parsedDueDate to ${day}
set time of parsedDueDate to (${hours} * hours) + (${minutes} * minutes)`;
  }
}