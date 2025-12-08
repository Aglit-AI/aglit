import type { CallToolResult } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { SessionTodoService } from '../../../../chat/session-todo-service';

/**
 * Tool for adding todo items to the session todo list.
 * Items are added in FIFO order and persist until the session ends.
 */
export class AddTodosTool extends BaseTool {
  constructor(private todoService: SessionTodoService) {
    super();
  }

  get id(): string {
    return 'p1_system_add_todos';
  }

  get displayName(): string {
    return 'Add Todos';
  }

  get description(): string {
    return `Add one or more todo items to the session task list. Call this FIRST at the start of every task to break down what you will do.

USAGE: Pass an array of strings in the "items" field.
Example: { "items": ["Step 1: Search for information", "Step 2: Analyze results", "Step 3: Provide summary"] }

The todos are visible to the user and must all be marked as done (with proof) or not possible before the session can be finalized.`;
  }

  get shortDescription(): string {
    return 'Add tasks to the session todo list';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        items: {
          type: 'array',
          description:
            'REQUIRED: An array of strings, where each string is a todo task. Example: ["Task 1", "Task 2", "Task 3"]. Must contain at least one item.',
          items: {
            type: 'string',
            description: 'A single todo item description (string)',
          },
          minItems: 1,
        },
      },
      required: ['items'],
    };
  }

  get autoExecute(): boolean {
    return true; // Safe to auto-execute - just adds items to list
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = context?.agentId;
    const sessionId = context?.sessionId;

    if (!agentId || !sessionId) {
      return this.createErrorResult('Missing agentId or sessionId in context', { windowId: 'system' });
    }

    const items = args.items;
    if (!Array.isArray(items) || items.length === 0) {
      return this.createErrorResult('items must be a non-empty array of strings', { windowId: 'system' });
    }

    // Filter and validate items
    const validItems = items
      .filter((item): item is string => typeof item === 'string')
      .map(item => item.trim())
      .filter(item => item.length > 0);

    if (validItems.length === 0) {
      return this.createErrorResult('No valid todo items provided', { windowId: 'system' });
    }

    try {
      const { addedItems, allItems } = await this.todoService.addTodos(
        agentId,
        sessionId,
        validItems
      );

      const addedList = addedItems
        .map((item, idx) => `${idx + 1}. ${item.content} (id: ${item.id})`)
        .join('\n');

      const summary = {
        total: allItems.length,
        pending: allItems.filter(i => i.status === 'pending').length,
        inProgress: allItems.filter(i => i.status === 'in_progress').length,
        completed: allItems.filter(i => i.status === 'completed').length,
        cancelled: allItems.filter(i => i.status === 'cancelled').length,
      };

      return this.createSuccessResult(
        {
          addedCount: addedItems.length,
          addedItems: addedItems.map(i => ({ id: i.id, content: i.content })),
          summary,
        },
        'system',
        `Added ${addedItems.length} todo(s):\n${addedList}\n\nTotal todos: ${summary.total} (${summary.pending} pending, ${summary.inProgress} in progress, ${summary.completed} completed, ${summary.cancelled} cancelled)`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to add todos: ${errorMessage}`, { windowId: 'system' });
    }
  }
}
