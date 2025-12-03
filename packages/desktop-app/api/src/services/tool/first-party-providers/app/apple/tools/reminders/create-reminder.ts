import { CallToolResult } from '@aglit-ai/types';
import { BaseAppleTool } from '../../base-apple-tool';
import {
  runEventKitCreateReminder,
  EventKitCreateReminderOptions,
} from '../calendar/eventkit-bridge';

/**
 * EventKit-based reminder creation tool (much faster than AppleScript)
 */
export class CreateReminderTool extends BaseAppleTool {
  get id(): string {
    return 'p1_app_create_reminder';
  }

  get name(): string {
    return 'p1_app_create_reminder';
  }

  get displayName(): string {
    return 'Create Reminder';
  }

  get description(): string {
    return 'Create a new reminder in the Reminders app using EventKit (native macOS API). Much faster and more reliable than AppleScript. Supports due dates, notes, priority levels, and alarms.';
  }

  get shortDescription(): string {
    return 'Create a reminder';
  }

  get categories(): string[] {
    return ['Apple', 'Reminders'];
  }

  get providerId(): string {
    return 'apple';
  }

  get requiredAppleBundleId(): string | undefined {
    // EventKit doesn't require the app to be running
    return undefined;
  }

  get desktopAppleBundleId(): string | undefined {
    // No desktop streaming needed
    return undefined;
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
          description: 'The title of the reminder',
        },
        listName: {
          type: 'string',
          description:
            'The name of the reminder list (optional, uses default list if not specified)',
        },
        dueDate: {
          type: 'string',
          description: 'Due date in ISO 8601 format (e.g., "2024-12-31T14:00:00"). Optional.',
        },
        notes: {
          type: 'string',
          description: 'Additional notes for the reminder (optional)',
        },
        priority: {
          type: 'number',
          enum: [0, 1, 5, 9],
          description:
            'Priority level: 0 = None, 1 = High, 5 = Medium, 9 = Low (optional, defaults to 0)',
        },
        alarmMinutes: {
          type: 'number',
          description:
            'Number of minutes before due date to trigger alarm (optional, requires dueDate)',
        },
      },
      required: ['title'],
    };
  }

  validateArgs(args: any): void {
    if (!args.title || typeof args.title !== 'string') {
      throw new Error('title is required and must be a string');
    }

    if (args.title.trim().length === 0) {
      throw new Error('title cannot be empty');
    }

    if (args.listName !== undefined && typeof args.listName !== 'string') {
      throw new Error('listName must be a string');
    }

    if (args.dueDate !== undefined && typeof args.dueDate !== 'string') {
      throw new Error('dueDate must be a string in ISO 8601 format');
    }

    if (args.notes !== undefined && typeof args.notes !== 'string') {
      throw new Error('notes must be a string');
    }

    if (args.priority !== undefined) {
      if (typeof args.priority !== 'number' || ![0, 1, 5, 9].includes(args.priority)) {
        throw new Error('priority must be one of: 0 (None), 1 (High), 5 (Medium), 9 (Low)');
      }
    }

    if (args.alarmMinutes !== undefined) {
      if (typeof args.alarmMinutes !== 'number' || args.alarmMinutes < 0) {
        throw new Error('alarmMinutes must be a non-negative number');
      }
      if (!args.dueDate) {
        throw new Error('alarmMinutes requires dueDate to be set');
      }
    }

    // Validate ISO 8601 date format if provided
    if (args.dueDate) {
      try {
        const date = new Date(args.dueDate);
        if (isNaN(date.getTime())) {
          throw new Error('Invalid date');
        }
      } catch (error) {
        throw new Error(
          'dueDate must be a valid ISO 8601 date string (e.g., "2024-12-31T14:00:00")'
        );
      }
    }
  }

  async execute(args: any): Promise<CallToolResult> {
    try {
      // Check macOS compatibility
      this.checkMacOSCompatibility();

      // Validate arguments
      this.validateArgs(args);

      console.log(`📝 [CreateReminder] Creating reminder via EventKit: "${args.title}"`);

      const options: EventKitCreateReminderOptions = {
        title: args.title,
        listName: args.listName,
        dueDate: args.dueDate,
        notes: args.notes || '',
        priority: args.priority,
        alarmMinutes: args.alarmMinutes,
      };

      const startTime = Date.now();
      const result = await runEventKitCreateReminder(options);
      const executionTime = Date.now() - startTime;

      if (result.error) {
        console.error(`❌ [CreateReminder] Failed:`, result.error);
        return this.formatErrorResult(result.error, {
          title: args.title,
          listName: args.listName,
          executionTime,
        });
      }

      if (!result.data) {
        return this.formatErrorResult('No data returned from EventKit');
      }

      const { reminder, list_used } = result.data;

      console.log(`✅ [CreateReminder] Created reminder in ${executionTime}ms`);

      // Format priority for display
      const priorityMap: Record<number, string> = {
        0: 'None',
        1: 'High',
        5: 'Medium',
        9: 'Low',
      };
      const priorityDisplay = priorityMap[reminder.priority] || 'None';

      // Build summary
      let summary = `✅ **Reminder created successfully**\n\n`;
      summary += `**Title:** ${reminder.title}\n`;
      summary += `**List:** ${reminder.list}\n`;

      if (reminder.due_date) {
        const dueDate = new Date(reminder.due_date);
        summary += `**Due Date:** ${dueDate.toLocaleString()}\n`;
      }

      if (reminder.notes && reminder.notes.length > 0) {
        summary += `**Notes:** ${reminder.notes}\n`;
      }

      summary += `**Priority:** ${priorityDisplay}\n`;
      summary += `\n**Execution time:** ${executionTime}ms`;

      return this.formatSuccessResult(summary, {
        reminder,
        list_used,
        executionTime,
      });
    } catch (error: any) {
      console.error('❌ [CreateReminder] Execution failed:', error);
      return this.formatErrorResult(
        error.message || 'An unexpected error occurred while creating the reminder'
      );
    }
  }
}
