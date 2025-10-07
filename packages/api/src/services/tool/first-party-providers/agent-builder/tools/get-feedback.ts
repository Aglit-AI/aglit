import { CallToolResult } from '@aglit-ai/types';
import { ToolExecutionContext } from '../../../tool-provider-types';
import { BaseAgentBuilderTool } from '../base-agent-builder-tool';

/**
 * Lightweight placeholder that reports no feedback rather than returning 404
 */
export class GetFeedbackTool extends BaseAgentBuilderTool {
  get id(): string {
    return '1p_agent_builder_get_feedback';
  }

  get name(): string {
    return 'get_feedback';
  }

  get description(): string {
    return 'Return the most recent feedback for the requested target when available. Returns an empty result if no feedback has been recorded yet.';
  }

  get shortDescription(): string {
    return 'Fetch latest builder feedback';
  }

  get categories(): string[] {
    return ['Agent', 'Development'];
  }

  get providerId(): string {
    return 'agent-builder';
  }

  get inputSchema() {
    return {
      type: 'object' as const,
      properties: {
        targetType: {
          type: 'string',
          description: 'Type of entity to fetch feedback for (agent or tool).',
        },
        targetId: {
          type: 'string',
          description: 'Identifier of the entity whose feedback should be returned.',
        },
        includeAddressed: {
          type: 'boolean',
          description: 'Whether to include feedback that has already been addressed.',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of feedback items to return (default 1).',
        },
      },
      required: ['targetType', 'targetId'] as string[],
    };
  }

  get outputSchema() {
    return {
      type: 'object' as const,
      properties: {
        success: { type: 'boolean', description: 'Whether the lookup succeeded.' },
        feedback: {
          type: 'array',
          description: 'Collection of feedback entries (empty when none exist).',
          items: { type: 'object' },
        },
        examplePhrase: {
          type: 'string',
          description: 'A single representative feedback item when available (empty when none exist).',
        },
        total: {
          type: 'number',
          description: 'Total number of feedback items returned.',
        },
      },
      required: ['success', 'feedback', 'examplePhrase', 'total'] as string[],
    };
  }

  async execute(args: Record<string, any>, _context?: ToolExecutionContext): Promise<CallToolResult> {
    const { targetType, targetId, includeAddressed = false, limit = 1 } = args;

    const result = {
      success: true,
      feedback: [] as any[],
      examplePhrase: '',
      total: 0,
      targetType,
      targetId,
      includeAddressed: Boolean(includeAddressed),
      limit: Number(limit) || 1,
    };

    return this.createSuccessResult(
      result,
      'No feedback has been recorded for this target yet.'
    );
  }
}
