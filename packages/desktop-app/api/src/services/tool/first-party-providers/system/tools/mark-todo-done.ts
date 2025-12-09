import type { CallToolResult, SessionTodoProof } from '@aglit-ai/types';

import { SessionTodoService } from '../../../../chat/session-todo-service';
import type { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseTool } from '../../base-tool';

/**
 * Tool for marking a todo item as done with proof (tool execution reference),
 * or as not possible with a reason.
 */
export class MarkTodoDoneTool extends BaseTool {
  constructor(private todoService: SessionTodoService) {
    super();
  }

  get id(): string {
    return 'p1_system_mark_todo_done';
  }

  get displayName(): string {
    return 'Mark Todo Done';
  }

  get description(): string {
    return `Mark a todo item as completed with proof, or as cancelled with a reason.

To mark as COMPLETED, provide proofViaTool with a reference to a tool execution that proves the task was done. The tool execution contains any frames/screenshots captured during execution.

IMPORTANT: For the best proof of completion, prefer visual tools (image analysis, browser interactions, screenshots, screen captures with annotations) over terminal/text-based tools. A screenshot clearly showing the completed work is ideal evidence. Image analysis must be used for things that require visual verification.

To mark as CANCELLED, provide cancelledType and cancelledReason. Types:
- "not_possible": Task cannot be done (missing permissions, external blocker, etc.)
- "no_longer_needed": Task is obsolete or superseded
- "blocked": Blocked by another task or dependency
- "error": Failed due to an error
- "other": Other reason

All todos must be resolved before the session can be finalized.`;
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
        proofViaTool: {
          type: 'object',
          description:
            'Reference to a tool execution that proves completion (the tool result includes any captured frames)',
          properties: {
            id: {
              type: 'string',
              description: 'The tool execution ID (ToolExecutionRecord.id)',
            },
            toolName: {
              type: 'string',
              description: 'The tool name/ID that was executed',
            },
            displayName: {
              type: 'string',
              description: 'Human-readable display name for the tool',
            },
            description: {
              type: 'string',
              description: 'Description of how this tool execution proves completion',
            },
          },
          required: ['id', 'toolName'],
        },
        windowId: {
          type: 'string',
          description:
            'Window ID from the tool execution result._meta.windowId. Required for proof to display the associated live stream. Extract this from the tool result that proves completion.',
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
      return this.createErrorResult('Missing agentId or sessionId in context', { windowId: 'system' });
    }

    const todoId = args.todoId;
    if (typeof todoId !== 'string' || !todoId.trim()) {
      return this.createErrorResult('todoId is required', { windowId: 'system' });
    }

    const proofViaTool = args.proofViaTool as Record<string, unknown> | undefined;
    const windowIdArg = args.windowId as string | undefined;
    const cancelledType = args.cancelledType as string | undefined;
    const cancelledReason = args.cancelledReason as string | undefined;
    const notes = args.notes as string | undefined;

    // Validate that exactly one action type is provided
    const hasToolProof = proofViaTool && typeof proofViaTool === 'object';
    const hasCancellation = typeof cancelledType === 'string' && cancelledType.trim().length > 0;

    const actionCount = [hasToolProof, hasCancellation].filter(Boolean).length;

    if (actionCount === 0) {
      return this.createErrorResult(
        'Must provide either proofViaTool (tool execution reference for completion) or cancelledType (for cancellation)',
        { windowId: 'system' }
      );
    }

    if (actionCount > 1) {
      return this.createErrorResult('Provide only ONE of: proofViaTool or cancelledType', { windowId: 'system' });
    }

    // Validate cancellation reason is provided when cancelling
    if (hasCancellation && (!cancelledReason || cancelledReason.trim().length === 0)) {
      return this.createErrorResult('cancelledReason is required when cancelledType is provided', { windowId: 'system' });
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
        const validTypes = ['not_possible', 'no_longer_needed', 'blocked', 'error', 'other'] as const;
        const typedCancelledType = validTypes.includes(cancelledType as typeof validTypes[number])
          ? (cancelledType as typeof validTypes[number])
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
          return this.createErrorResult(`Failed to update todo '${todoId}'`, { windowId: 'system' });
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

      // Build proof object from tool execution reference
      const id = proofViaTool!.id as string;
      const toolName = proofViaTool!.toolName as string;
      const displayName = proofViaTool!.displayName as string | undefined;
      const description = proofViaTool!.description as string | undefined;

      if (!id || !toolName) {
        return this.createErrorResult('proofViaTool requires id and toolName', { windowId: 'system' });
      }

      const proof: SessionTodoProof = {
        id,
        toolName,
        displayName,
        timestamp: Date.now(),
        description,
        success: true,
        // Persist windowId as streamId for live stream lookup after session reload
        streamId: windowIdArg,
      };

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

      const proofSummary = `Tool: ${displayName || toolName} (${id})`;

      return this.createSuccessResult(
        {
          todoId: updatedItem.id,
          content: updatedItem.content,
          status: updatedItem.status,
          proof: {
            id,
            toolName,
            displayName,
          },
        },
        'system',
        `Marked todo as completed: "${updatedItem.content}"\nProof: ${proofSummary}`
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      return this.createErrorResult(`Failed to mark todo as done: ${errorMessage}`, { windowId: 'system' });
    }
  }
}
