import type { CallToolResult, SessionTodoItem, SessionTodoItemStatus } from '@aglit-ai/types';

import { BaseTool } from '../../base-tool';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { SessionTodoService } from '../../../../chat/session-todo-service';

/**
 * Tool for viewing the session todo list.
 */
export class ViewTodosTool extends BaseTool {
  constructor(private todoService: SessionTodoService) {
    super();
  }

  get id(): string {
    return 'p1_system_view_todos';
  }

  get displayName(): string {
    return 'View Todos';
  }

  get description(): string {
    return `View the current session todo list with status and proof of completion. Shows all todos in FIFO order. Completed items remain visible with their proof (tool execution reference).

Use this to check what tasks remain before calling p1_system_finalize_message.`;
  }

  get shortDescription(): string {
    return 'View the session todo list';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        statusFilter: {
          type: 'string',
          enum: ['pending', 'in_progress', 'completed', 'not_possible', 'unresolved', 'resolved'],
          description:
            'Filter todos by status. "unresolved" shows pending + in_progress, "resolved" shows completed + not_possible. Omit to show all.',
        },
        includeProofs: {
          type: 'boolean',
          description: 'Include proof details in the response (default: true)',
          default: true,
        },
      },
      required: [],
    };
  }

  get autoExecute(): boolean {
    return true; // Safe to auto-execute - read-only
  }

  async execute(
    args: Record<string, unknown>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = context?.agentId;
    const sessionId = context?.sessionId;

    if (!agentId || !sessionId) {
      return this.createErrorResult('Missing agentId or sessionId in context', {
        windowId: 'system',
      });
    }

    const statusFilter = args.statusFilter as string | undefined;
    const includeProofs = args.includeProofs !== false;

    try {
      let items = await this.todoService.list(agentId, sessionId);
      const summary = await this.todoService.getSummary(agentId, sessionId);

      // Apply filter
      if (statusFilter) {
        if (statusFilter === 'unresolved') {
          items = items.filter(
            i => i.status === 'pending' || i.status === 'in_progress' || i.status === 'processing'
          );
        } else if (statusFilter === 'resolved') {
          items = items.filter(i => i.status === 'completed' || i.status === 'cancelled');
        } else {
          items = items.filter(i => i.status === statusFilter);
        }
      }

      // Format items for display
      const formattedItems = items.map(item => this.formatTodoItem(item, includeProofs));

      // Build text output
      const statusSymbols: Record<SessionTodoItemStatus, string> = {
        pending: '○',
        processing: '◔',
        in_progress: '◐',
        completed: '●',
        cancelled: '✗',
      };

      const todoListText =
        items.length === 0
          ? '(No todos matching filter)'
          : items
              .map((item, idx) => {
                const symbol = statusSymbols[item.status];
                const typeLabel = item.type === 'message' ? '[msg]' : '[todo]';
                let line = `${idx + 1}. ${symbol} ${typeLabel} [${item.status}] ${item.content}`;
                line += ` (id: ${item.id})`;

                if (item.status === 'completed' && item.proof && includeProofs) {
                  const proofSummary = `Tool: ${item.proof.displayName || item.proof.toolName} (${item.proof.id})`;
                  line += `\n   Proof: ${proofSummary}`;
                } else if (
                  item.status === 'cancelled' &&
                  (item.cancelledReason || item.reasonNotPossible)
                ) {
                  line += `\n   Reason: ${item.cancelledReason || item.reasonNotPossible}`;
                }

                return line;
              })
              .join('\n');

      const summaryText = `\nSummary: ${summary.total} total | ${summary.pending} pending | ${summary.inProgress} in progress | ${summary.completed} completed | ${summary.cancelled} cancelled`;

      // Only check todo-type items for finalization
      const todoItems = items.filter(i => i.type === 'todo');
      const unresolvedTodos = todoItems.filter(
        i => i.status === 'pending' || i.status === 'in_progress'
      );
      const canFinalizeText =
        unresolvedTodos.length === 0
          ? '\n✓ All todos resolved - session can be finalized'
          : `\n⚠ ${unresolvedTodos.length} unresolved todo(s) - must complete before finalizing`;

      return this.createSuccessResult(
        {
          items: formattedItems,
          summary,
          canFinalize: unresolvedTodos.length === 0,
        },
        'system',
        `Todo List:\n${todoListText}${summaryText}${canFinalizeText}`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to view todos: ${errorMessage}`, {
        windowId: 'system',
      });
    }
  }

  private formatTodoItem(item: SessionTodoItem, includeProofs: boolean): Record<string, unknown> {
    const formatted: Record<string, unknown> = {
      id: item.id,
      content: item.content,
      status: item.status,
      type: item.type || 'message',
      order: item.order,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };

    if (item.completedAt) {
      formatted.completedAt = item.completedAt;
    }

    if (item.metadata?.notes) {
      formatted.notes = item.metadata.notes;
    }

    if (item.status === 'cancelled') {
      if (item.cancelledType) {
        formatted.cancelledType = item.cancelledType;
      }
      if (item.cancelledReason || item.reasonNotPossible) {
        formatted.cancelledReason = item.cancelledReason || item.reasonNotPossible;
        // Keep for backwards compatibility
        formatted.reasonNotPossible = item.cancelledReason || item.reasonNotPossible;
      }
    }

    if (item.status === 'completed' && item.proof && includeProofs) {
      formatted.proof = {
        id: item.proof.id,
        toolName: item.proof.toolName,
        displayName: item.proof.displayName,
        description: item.proof.description,
        timestamp: item.proof.timestamp,
      };
    }

    return formatted;
  }
}
