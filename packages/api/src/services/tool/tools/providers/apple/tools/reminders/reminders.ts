import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import { AppleScriptContext } from '../../types';
import { EXECUTION_TIMEOUTS, ERROR_MESSAGES } from '../../constants';

/**
 * Tool for managing reminders via macOS Reminders app
 */
export class RemindersTool extends BaseAppleTool {
  get id(): string {
    return '1p_apple_reminders';
  }

  get name(): string {
    return '1p_apple_reminders';
  }

  get description(): string {
    return 'Create, read, complete, and manage reminders using the macOS Reminders app. Can organize reminders in lists and set due dates.';
  }

  get shortDescription(): string {
    return 'Create and manage reminders';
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

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'list', 'search', 'complete', 'delete', 'list_lists', 'create_list'],
          description: 'Action to perform: create reminder, list reminders, search reminders, complete reminder, delete reminder, list reminder lists, or create new list'
        },
        title: {
          type: 'string',
          description: 'Reminder title/text (required for create action)'
        },
        list_name: {
          type: 'string',
          description: 'Name of reminder list to use (optional, default: Reminders)',
          default: 'Reminders'
        },
        due_date: {
          type: 'string',
          description: 'Due date for reminder in format "YYYY-MM-DD" or "YYYY-MM-DD HH:MM" (optional for create action)'
        },
        notes: {
          type: 'string',
          description: 'Additional notes for the reminder (optional for create action)'
        },
        priority: {
          type: 'string',
          enum: ['none', 'low', 'medium', 'high'],
          description: 'Priority level for the reminder (optional for create action)',
          default: 'none'
        },
        query: {
          type: 'string',
          description: 'Search query for reminder text or notes (required for search action)'
        },
        reminder_name: {
          type: 'string',
          description: 'Name/title of the reminder to complete or delete (required for complete, delete actions)'
        },
        show_completed: {
          type: 'boolean',
          description: 'Include completed reminders in results (default: false)',
          default: false
        },
        limit: {
          type: 'number',
          description: 'Maximum number of results to return (default: 20)',
          default: 20,
          minimum: 1,
          maximum: 100
        }
      },
      required: ['action']
    };
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      this.checkMacOSCompatibility();

      const {
        action,
        title,
        list_name = 'Reminders',
        due_date,
        notes,
        priority = 'none',
        query,
        reminder_name,
        show_completed = false,
        limit = 20
      } = args;

      if (!action) {
        return this.formatErrorResult('Action is required');
      }

      switch (action) {
        case 'create':
          return await this.createReminder(title, list_name, due_date, notes, priority);
        case 'list':
          return await this.listReminders(list_name, show_completed, limit);
        case 'search':
          return await this.searchReminders(query, show_completed, limit);
        case 'complete':
          return await this.completeReminder(reminder_name, list_name);
        case 'delete':
          return await this.deleteReminder(reminder_name, list_name);
        case 'list_lists':
          return await this.listReminderLists();
        case 'create_list':
          return await this.createReminderList(list_name);
        default:
          return this.formatErrorResult(`Unknown action: ${action}`);
      }

    } catch (error: any) {
      console.error(`❌ [RemindersTool] Error:`, error);
      return this.formatErrorResult(error.message || 'Failed to execute reminders operation');
    }
  }

  private async createReminder(title: string, listName: string, dueDate?: string, notes?: string, priority: string = 'none'): Promise<CallToolResult> {
    if (!title) {
      return this.formatErrorResult('Title is required for create action');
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
          set targetList to list "${this.escapeAppleScriptString(listName)}"
        on error
          -- Create list if it doesn't exist
          set targetList to make new list with properties {name:"${this.escapeAppleScriptString(listName)}"}
        end try

        set newReminder to make new reminder in targetList with properties {name:"${this.escapeAppleScriptString(title)}"}

        ${notes ? `set body of newReminder to "${this.escapeAppleScriptString(notes)}"` : ''}
        ${priority !== 'none' ? `set priority of newReminder to ${priorityMap[priority]}` : ''}

        ${dueDate ? `
        try
          set due date of newReminder to date "${this.escapeAppleScriptString(dueDate)}"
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
  }

  private async listReminders(listName: string, showCompleted: boolean, limit: number): Promise<CallToolResult> {
    const script = `
      tell application "Reminders"
        try
          set targetList to list "${this.escapeAppleScriptString(listName)}"
          set remindersList to reminders of targetList
          set remindersCount to count of remindersList

          if remindersCount is 0 then
            return "No reminders found in list: ${this.escapeAppleScriptString(listName)}"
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
            if ${showCompleted} or (not isCompleted) then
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

          return "⏰ " & listName & " list (" & remindersCount & " total reminders, showing " & count & "):\\n" & (resultList as string)
        on error errorMessage
          return "Error: Could not access list '" & "${listName}" & "' - " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to list reminders');
    }

    return this.formatSuccessResult(`⏰ **Reminders in ${listName}**\n\n${result.output}`);
  }

  private async searchReminders(query: string, showCompleted: boolean, limit: number): Promise<CallToolResult> {
    if (!query || query.trim().length === 0) {
      return this.formatErrorResult('Search query is required for search action');
    }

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
          if ${showCompleted} or (not isCompleted) then
            if (reminderName contains "${query}") or (reminderBody contains "${query}") then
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
          return "No reminders found matching: ${query}"
        else
          return "Found " & (count of searchResults) & " reminders matching '${query}':\\n" & (searchResults as string)
        end if
      end tell
    `;

    const context: AppleScriptContext = {
      script: script.replace(/\${query}/g, this.escapeAppleScriptString(query)),
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to search reminders');
    }

    return this.formatSuccessResult(`🔍 **Search Results**\n\n${result.output}`);
  }

  private async completeReminder(reminderName: string, listName: string): Promise<CallToolResult> {
    if (!reminderName) {
      return this.formatErrorResult('Reminder name is required for complete action');
    }

    const script = `
      tell application "Reminders"
        try
          set targetList to list "${this.escapeAppleScriptString(listName)}"
          set remindersList to reminders of targetList
          set reminderFound to false

          repeat with currentReminder in remindersList
            if name of currentReminder is "${this.escapeAppleScriptString(reminderName)}" then
              set reminderFound to true
              set completed of currentReminder to true
              return "Reminder completed: ${this.escapeAppleScriptString(reminderName)}"
            end if
          end repeat

          if not reminderFound then
            return "Reminder not found: ${this.escapeAppleScriptString(reminderName)} in list ${this.escapeAppleScriptString(listName)}"
          end if
        on error errorMessage
          return "Error completing reminder: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to complete reminder');
    }

    return this.formatSuccessResult(`✅ **Reminder Completed**\n\n${result.output}`);
  }

  private async deleteReminder(reminderName: string, listName: string): Promise<CallToolResult> {
    if (!reminderName) {
      return this.formatErrorResult('Reminder name is required for delete action');
    }

    const script = `
      tell application "Reminders"
        try
          set targetList to list "${this.escapeAppleScriptString(listName)}"
          set remindersList to reminders of targetList
          set reminderFound to false

          repeat with currentReminder in remindersList
            if name of currentReminder is "${this.escapeAppleScriptString(reminderName)}" then
              set reminderFound to true
              delete currentReminder
              return "Reminder deleted: ${this.escapeAppleScriptString(reminderName)}"
            end if
          end repeat

          if not reminderFound then
            return "Reminder not found: ${this.escapeAppleScriptString(reminderName)} in list ${this.escapeAppleScriptString(listName)}"
          end if
        on error errorMessage
          return "Error deleting reminder: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to delete reminder');
    }

    return this.formatSuccessResult(`🗑️ **Reminder Deleted**\n\n${result.output}`);
  }

  private async listReminderLists(): Promise<CallToolResult> {
    const script = `
      tell application "Reminders"
        set listsList to lists
        set listsCount to count of listsList

        if listsCount is 0 then
          return "No reminder lists found"
        end if

        set resultList to {}

        repeat with i from 1 to listsCount
          set currentList to item i of listsList
          set listName to name of currentList
          set remindersCount to count of reminders of currentList
          set completedCount to count of (reminders of currentList whose completed is true)
          set pendingCount to remindersCount - completedCount

          set listInfo to (i as string) & ". " & listName & " (" & pendingCount & " pending, " & completedCount & " completed)"
          set end of resultList to listInfo
        end repeat

        return "📋 Available reminder lists (" & listsCount & " total):\\n" & (resultList as string)
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to list reminder lists');
    }

    return this.formatSuccessResult(`📋 **Available Reminder Lists**\n\n${result.output}`);
  }

  private async createReminderList(listName: string): Promise<CallToolResult> {
    if (!listName) {
      return this.formatErrorResult('List name is required for create_list action');
    }

    const script = `
      tell application "Reminders"
        try
          set newList to make new list with properties {name:"${this.escapeAppleScriptString(listName)}"}
          return "Reminder list created: " & name of newList
        on error errorMessage
          return "Error creating list: " & errorMessage
        end try
      end tell
    `;

    const context: AppleScriptContext = {
      script,
      returnType: 'string',
      timeout: EXECUTION_TIMEOUTS.GENERIC_SCRIPT
    };

    const result = await this.executeAppleScript(context);

    if (!result.success) {
      return this.formatErrorResult(result.error || 'Failed to create reminder list');
    }

    return this.formatSuccessResult(`📋 **Reminder List Created**\n\n${result.output}`);
  }
}