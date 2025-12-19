import type { CallToolResult, SessionTodoProof } from '@aglit-ai/types';

import { ChatHistoryService } from '../../../../chat/chat-history-service';
import { SessionTodoService } from '../../../../chat/session-todo-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

/**
 * Tool for marking a todo item as done with proof (tool execution reference),
 * or as not possible with a reason.
 */
export class MarkTodoDoneTool extends BaseTool {
  constructor(
    private todoService: SessionTodoService,
    private chatHistoryService: ChatHistoryService
  ) {
    super();
  }

  get id(): string {
    return 'p1_system_mark_todo_done';
  }

  get displayName(): string {
    return 'Mark Todo Done';
  }

  get description(): string {
    return `Mark todo as completed using a tool execution ID (backend derives proof) or cancelled (cancelledType: not_possible|no_longer_needed|blocked|error|other).`;
  }

  get shortDescription(): string {
    return 'Mark a todo as done with proof or as cancelled';
  }

  get categories(): string[] {
    return ['System'];
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        todoId: {
          type: 'string',
          description: 'The ID of the todo item to mark as done',
        },
        toolExecutionId: {
          type: 'string',
          description:
            'Tool execution ID (executionId/tool_use_id). The backend will resolve proof metadata automatically.',
        },
        windowId: {
          type: 'string',
          description:
            'Optional: window/stream ID override. Normally derived automatically from the tool execution metadata.',
        },
        cancelledType: {
          type: 'string',
          enum: ['not_possible', 'no_longer_needed', 'blocked', 'error', 'other'],
          description:
            'Type of cancellation. Use "not_possible" if task cannot be done, "no_longer_needed" if obsolete, "blocked" if waiting on something else, "error" if failed due to error, "other" for other reasons.',
        },
        cancelledReason: {
          type: 'string',
          description:
            'If the task is cancelled, provide the reason here. Required when cancelledType is provided.',
        },
        notes: {
          type: 'string',
          description: 'Optional additional notes about the completion',
        },
      },
      required: ['todoId'],
    };
  }

  get autoExecute(): boolean {
    return true; // Safe to auto-execute - just updates todo status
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

    const todoId = args.todoId;
    if (typeof todoId !== 'string' || !todoId.trim()) {
      return this.createErrorResult('todoId is required', { windowId: 'system' });
    }

    const toolExecutionIdArg =
      typeof args.toolExecutionId === 'string' && args.toolExecutionId.trim().length > 0
        ? args.toolExecutionId.trim()
        : undefined;
    const windowIdArg = args.windowId as string | undefined;
    const cancelledType = args.cancelledType as string | undefined;
    const cancelledReason = args.cancelledReason as string | undefined;
    const notes = args.notes as string | undefined;

    // Validate that exactly one action type is provided
    const hasToolProof = Boolean(toolExecutionIdArg);
    const hasCancellation = typeof cancelledType === 'string' && cancelledType.trim().length > 0;

    const actionCount = [hasToolProof, hasCancellation].filter(Boolean).length;

    if (actionCount === 0) {
      return this.createErrorResult(
        'Must provide either toolExecutionId (for completion) or cancelledType (for cancellation)',
        { windowId: 'system' }
      );
    }

    if (actionCount > 1) {
      return this.createErrorResult(
        'Provide only ONE of: toolExecutionId/proofViaTool or cancelledType',
        {
          windowId: 'system',
        }
      );
    }

    // Validate cancellation reason is provided when cancelling
    if (hasCancellation && (!cancelledReason || cancelledReason.trim().length === 0)) {
      return this.createErrorResult('cancelledReason is required when cancelledType is provided', {
        windowId: 'system',
      });
    }

    try {
      // Check if todo exists
      const existingTodo = await this.todoService.getItem(agentId, sessionId, todoId);
      if (!existingTodo) {
        return this.createErrorResult(`Todo with id '${todoId}' not found`, { windowId: 'system' });
      }

      // Already resolved?
      if (existingTodo.status === 'completed' || existingTodo.status === 'cancelled') {
        return this.createErrorResult(
          `Todo '${todoId}' is already ${existingTodo.status}. Cannot update resolved todos.`,
          { windowId: 'system' }
        );
      }

      // Handle cancellation case
      if (hasCancellation) {
        const validTypes = [
          'not_possible',
          'no_longer_needed',
          'blocked',
          'error',
          'other',
        ] as const;
        const typedCancelledType = validTypes.includes(cancelledType as (typeof validTypes)[number])
          ? (cancelledType as (typeof validTypes)[number])
          : 'other';

        const updatedItem = await this.todoService.markCancelled(
          agentId,
          sessionId,
          todoId,
          typedCancelledType,
          cancelledReason!.trim(),
          notes
        );

        if (!updatedItem) {
          return this.createErrorResult(`Failed to update todo '${todoId}'`, {
            windowId: 'system',
          });
        }

        const typeLabel = {
          not_possible: 'not possible',
          no_longer_needed: 'no longer needed',
          blocked: 'blocked',
          error: 'error',
          other: 'cancelled',
        }[typedCancelledType];

        return this.createSuccessResult(
          {
            todoId: updatedItem.id,
            content: updatedItem.content,
            status: updatedItem.status,
            cancelledType: updatedItem.cancelledType,
            cancelledReason: updatedItem.cancelledReason,
          },
          'system',
          `Marked todo as ${typeLabel}: "${updatedItem.content}"\nReason: ${updatedItem.cancelledReason}`
        );
      }

      // Build proof object from tool execution ID
      const executionId = toolExecutionIdArg;

      if (!executionId) {
        return this.createErrorResult('toolExecutionId is required to mark a todo as completed', {
          windowId: 'system',
        });
      }

      const proof =
        (await this.resolveProof(
          agentId,
          sessionId,
          executionId,
          undefined,
          undefined,
          windowIdArg
        )) || null;

      if (!proof) {
        return this.createErrorResult(
          `Could not find tool execution '${executionId}' for proof. Ensure the ID is correct and the session contains that execution.`,
          { windowId: 'system' }
        );
      }

      const updatedItem = await this.todoService.markTodoDone(
        agentId,
        sessionId,
        todoId,
        proof,
        notes
      );

      if (!updatedItem) {
        return this.createErrorResult(`Failed to update todo '${todoId}'`);
      }

      const proofSummary = `Tool: ${proof.displayName || proof.toolName} (${proof.id})`;

      return this.createSuccessResult(
        {
          todoId: updatedItem.id,
          content: updatedItem.content,
          status: updatedItem.status,
          proof: {
            id: proof.id,
            toolName: proof.toolName,
            displayName: proof.displayName,
          },
        },
        'system',
        `Marked todo as completed: "${updatedItem.content}"\nProof: ${proofSummary}`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to mark todo as done: ${errorMessage}`, {
        windowId: 'system',
      });
    }
  }

  /**
   * Resolve a SessionTodoProof from a tool execution ID by reading the session history.
   * Falls back to deprecated proofViaTool/windowId when needed.
   */
  private async resolveProof(
    agentId: string,
    sessionId: string,
    executionId: string,
    fallbackDisplayName?: string,
    fallbackToolName?: string,
    fallbackWindowId?: string
  ): Promise<SessionTodoProof | null> {
    try {
      const conversation = await this.chatHistoryService.getConversationById(sessionId, agentId);
      const execution = conversation?.toolExecutions?.find(t => t.id === executionId);

      if (!execution) {
        return null;
      }

      const meta = (execution as any)._meta || {};
      const metadata = (execution.metadata as Record<string, unknown> | undefined) || {};
      const timestamp =
        execution.timestamp instanceof Date
          ? execution.timestamp.getTime()
          : new Date(execution.timestamp).getTime();

      const streamId =
        meta?.latestFrame?.streamId ||
        meta?.afterFrame?.streamId ||
        meta?.streamId ||
        meta?.windowId ||
        (metadata.windowId as string | undefined) ||
        fallbackWindowId;

      return {
        id: executionId,
        toolName: execution.toolName || fallbackToolName || 'unknown_tool',
        displayName: execution.displayName || (metadata.displayName as string | undefined) || fallbackDisplayName,
        timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
        description: (metadata.description as string | undefined) || undefined,
        success: execution.isError === true ? false : true,
        streamId,
      };
    } catch (error) {
      console.warn(
        '[MarkTodoDone] Failed to resolve proof from toolExecutionId:',
        executionId,
        error
      );
      return null;
    }
  }
}
